"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../extension/background.js"), "utf8")
  .replace("const TAB_LOAD_TIMEOUT_MS = 15000;", "const TAB_LOAD_TIMEOUT_MS = 30;")
  .replace("const CONTENT_READY_TIMEOUT_MS = 15000;", "const CONTENT_READY_TIMEOUT_MS = 30;")
  .replace("const CONTENT_RESPONSE_TIMEOUT_MS = 30000;", "const CONTENT_RESPONSE_TIMEOUT_MS = 30;")
  .replace("const CONTENT_RETRY_MS = 100;", "const CONTENT_RETRY_MS = 1;");

function event() {
  const listeners = new Set();
  return {
    addListener(listener) { listeners.add(listener); },
    removeListener(listener) { listeners.delete(listener); },
    emit(...args) { for (const listener of [...listeners]) listener(...args); },
    get size() { return listeners.size; }
  };
}

async function loadBackground(options = {}) {
  let bridgeConsentGranted = options.bridgeConsentGranted ?? false;
  const ports = [];
  const runtimeListeners = {};
  const createdTabs = [];
  const sentMessages = [];
  const onUpdated = event();
  const onRemoved = event();
  let existingTabs = (options.tabs || []).map((tab) => ({ status: "complete", ...tab }));
  let nextTabId = 100;
  const chrome = {
    runtime: {
      onInstalled: { addListener(listener) { runtimeListeners.installed = listener; } },
      onMessage: { addListener(listener) { runtimeListeners.message = listener; } },
      onStartup: { addListener(listener) { runtimeListeners.startup = listener; } },
      openOptionsPage() {},
      connectNative(name) {
        const messages = [];
        const port = {
          name,
          messages,
          disconnect() {},
          onDisconnect: { addListener(listener) { port.disconnectListener = listener; } },
          onMessage: { addListener(listener) { port.messageListener = listener; } },
          postMessage(message) { messages.push(message); }
        };
        ports.push(port);
        return port;
      }
    },
    storage: {
      local: {
        async get() { return { bridgeConsentGranted }; },
        async set(value) { bridgeConsentGranted = value.bridgeConsentGranted; }
      }
    },
    tabs: {
      onUpdated,
      onRemoved,
      async query({ url }) {
        const domains = url.join(" ");
        return existingTabs.filter((tab) => domains.includes(new URL(tab.url).hostname.replace(/^www\./, "")));
      },
      async create(createProperties) {
        const tab = { id: nextTabId++, url: createProperties.url, active: createProperties.active, status: options.createdStatus || "complete" };
        createdTabs.push(tab);
        existingTabs.push(tab);
        return tab;
      },
      async update(tabId, updateProperties) {
        const tab = existingTabs.find((candidate) => candidate.id === tabId);
        if (!tab) throw new Error("No tab with id");
        Object.assign(tab, updateProperties, { status: "complete" });
        return tab;
      },
      async get(tabId) {
        if (options.getError) throw options.getError;
        const tab = existingTabs.find((candidate) => candidate.id === tabId);
        if (!tab) throw new Error("No tab with id");
        return tab;
      },
      async sendMessage(tabId, message) {
        sentMessages.push({ tabId, message });
        if (options.sendMessage) return options.sendMessage(tabId, message, sentMessages.length);
        if (message.action === "fb_control_ping") return { ready: true };
        return { result: { action: message.action, params: message.params } };
      }
    }
  };
  vm.runInNewContext(source, {
    chrome,
    clearInterval() {},
    clearTimeout,
    console,
    Date,
    Promise,
    setInterval() { return 1; },
    setTimeout,
    URL
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { chrome, createdTabs, onRemoved, onUpdated, ports, runtimeListeners, sentMessages };
}

async function rpc(background, method, params, id = 1) {
  const port = background.ports[0];
  await port.messageListener({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
  const deadline = Date.now() + 250;
  while (Date.now() < deadline) {
    const response = port.messages.find((message) => message.id === id);
    if (response) return response;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`RPC ${method} did not respond`);
}

test("service-worker evaluation reconnects only after persisted consent", async () => {
  assert.equal((await loadBackground()).ports.length, 0);
  const approved = await loadBackground({ bridgeConsentGranted: true });
  assert.equal(approved.ports[0].name, "com.fb_control.bridge");
});

test("successful setup message persists consent before connecting", async () => {
  const background = await loadBackground();
  await background.runtimeListeners.message({ type: "bridge_connect" });
  assert.equal(background.ports.length, 1);
});

for (const [method, expectedUrl] of [
  ["open_facebook", "https://www.facebook.com/"],
  ["open_messenger", "https://www.messenger.com/"]
]) {
  test(`${method} creates a complete, content-ready tab`, async () => {
    const background = await loadBackground({ bridgeConsentGranted: true });
    const response = await rpc(background, method);
    assert.equal(background.createdTabs[0].url, expectedUrl);
    assert.equal(response.result.success, true);
    assert.equal(response.result.tab.id, background.createdTabs[0].id);
  });
}

test("list_contacts auto-opens Messenger and returns the content-script result", async () => {
  const contacts = [{ id: "1001", name: "Alice" }];
  const background = await loadBackground({
    bridgeConsentGranted: true,
    sendMessage(_tabId, message) {
      return message.action === "fb_control_ping" ? { ready: true } : { result: contacts };
    }
  });
  const response = await rpc(background, "list_contacts");
  assert.equal(background.createdTabs[0].url, "https://www.messenger.com/");
  assert.deepEqual(response.result, contacts);
});

test("list_chats preserves its result wrapper and stable chat identity", async () => {
  const result = { chats: [{ id: "1001", name: "Alice", preview: "Hi" }], count: 1, url: "https://www.messenger.com/" };
  const background = await loadBackground({
    bridgeConsentGranted: true,
    sendMessage(_tabId, message) {
      return message.action === "fb_control_ping" ? { ready: true } : { result };
    }
  });
  assert.deepEqual((await rpc(background, "list_chats")).result, result);
});

test("open_chat accepts one selector and forwards it unchanged", async () => {
  const background = await loadBackground({ bridgeConsentGranted: true, tabs: [{ id: 7, url: "https://www.messenger.com/" }] });
  const response = await rpc(background, "open_chat", { chat_name: "Alice" });
  assert.equal(response.result.action, "open_chat");
  assert.equal(response.result.params.chat_name, "Alice");
});

for (const params of [undefined, {}, { chat_id: "1", chat_name: "Alice" }, { chat_id: "" }]) {
  test(`open_chat rejects invalid selector ${JSON.stringify(params)}`, async () => {
    const background = await loadBackground({ bridgeConsentGranted: true });
    const response = await rpc(background, "open_chat", params);
    assert.equal(response.error.code, -32602);
    assert.equal(background.createdTabs.length, 0);
  });
}

test("existing read_feed auto-opens Facebook and retries content readiness without repeating the action", async () => {
  let pings = 0;
  const background = await loadBackground({
    bridgeConsentGranted: true,
    sendMessage(_tabId, message) {
      if (message.action === "fb_control_ping") {
        pings += 1;
        if (pings < 3) throw new Error("Receiving end does not exist");
        return { ready: true };
      }
      return { result: { posts: [] } };
    }
  });
  const response = await rpc(background, "read_feed");
  assert.deepEqual(response.result.posts, []);
  assert.equal(background.sentMessages.filter(({ message }) => message.action === "read_feed").length, 1);
});

for (const [method, params, expectedUrl] of [
  ["list_groups", undefined, "https://www.facebook.com/groups/"],
  ["read_group_feed", { group_id: "12345", limit: 2 }, "https://www.facebook.com/groups/12345/"],
  ["read_post", { post_url: "https://www.facebook.com/groups/12345/posts/67890/", comment_limit: 4 }, "https://www.facebook.com/groups/12345/posts/67890/"],
  ["search_in_group", { group_id: "my.group", query: "hello world", limit: 3 }, "https://www.facebook.com/groups/my.group/search/?q=hello%20world"],
  ["search_groups", { query: "robot clubs", limit: 5 }, "https://www.facebook.com/search/groups/?q=robot%20clubs"],
  ["join_group", { group_id: "12345", confirm: true }, "https://www.facebook.com/groups/12345/"],
  ["read_notifications", { limit: 10 }, "https://www.facebook.com/notifications/"],
  ["read_profile", undefined, "https://www.facebook.com/me/"],
  ["read_profile", { profile_url: "https://www.facebook.com/example.user" }, "https://www.facebook.com/example.user"],
  ["react_post", { post_url: "https://www.facebook.com/example/posts/123", type: "love", confirm: true }, "https://www.facebook.com/example/posts/123"],
  ["create_post", { target: "group", group_id: "12345", text: "Fixture post", confirm: true }, "https://www.facebook.com/groups/12345/"],
  ["create_post", { target: "feed", text: "Fixture post", link: "https://example.com/resource", confirm: true }, "https://www.facebook.com/"],
  ["comment_post", { post_url: "https://www.facebook.com/groups/12345/posts/67890/", text: "Fixture comment", confirm: true }, "https://www.facebook.com/groups/12345/posts/67890/"]
]) {
  test(`${method} navigates an existing Facebook tab and forwards params`, async () => {
    const background = await loadBackground({ bridgeConsentGranted: true, tabs: [{ id: 9, url: "https://www.facebook.com/" }] });
    const response = await rpc(background, method, params);
    const tab = await background.chrome.tabs.get(9);
    assert.equal(tab.url, expectedUrl);
    assert.equal(response.result.action, method);
    assert.deepEqual(JSON.parse(JSON.stringify(response.result.params)), params || {});
  });
}

for (const [method, params] of [
  ["read_group_feed", {}],
  ["read_group_feed", { group_id: "bad/id" }],
  ["search_in_group", { group_id: "123", query: "" }],
  ["read_post", { post_url: "https://evil.example/groups/1/posts/2" }],
  ["read_post", { post_url: "https://www.facebook.com/groups/1" }],
  ["search_groups", { query: "" }],
  ["join_group", { group_id: "123" }],
  ["join_group", { group_id: "bad/id", confirm: true }],
  ["join_group", { group_id: "123", group_url: "https://www.facebook.com/groups/123/", confirm: true }],
  ["join_group", { group_url: "https://evil.example/groups/123/", confirm: true }]
  , ["react_post", { post_url: "https://www.facebook.com/example/posts/1", type: "like" }]
  , ["react_post", { post_url: "https://www.facebook.com/example/posts/1", type: "poke", confirm: true }]
  , ["react_post", { post_url: "https://evil.example/posts/1", type: "like", confirm: true }]
  , ["read_profile", { profile_url: "https://evil.example/person" }]
  , ["read_profile", { profile_url: "https://www.facebook.com/groups/123/" }]
  , ["read_profile", { profile_url: "https://www.facebook.com/search/people/" }]
  , ["create_post", { target: "feed", text: "no confirmation" }]
  , ["create_post", { text: "missing target", confirm: true }]
  , ["create_post", { target: "feed", group_id: "123", text: "ambiguous", confirm: true }]
  , ["create_post", { target: "group", group_id: "bad/id", text: "unsafe", confirm: true }]
  , ["create_post", { target: "group", text: "missing group", confirm: true }]
  , ["create_post", { target: "feed", text: "   ", confirm: true }]
  , ["create_post", { target: "feed", text: "unsafe link", link: "javascript:alert(1)", confirm: true }]
  , ["create_post", { target: "feed", text: "empty link", link: "", confirm: true }]
  , ["comment_post", { post_url: "https://evil.example/posts/1", text: "unsafe", confirm: true }]
  , ["comment_post", { post_url: "https://www.facebook.com/posts/1", text: "no confirmation" }]
  , ["comment_post", { post_url: "https://www.facebook.com/posts/1", text: "", confirm: true }]
]) {
  test(`${method} rejects unsafe or missing navigation params`, async () => {
    const background = await loadBackground({ bridgeConsentGranted: true });
    const response = await rpc(background, method, params);
    assert.equal(response.error.code, -32602);
    assert.equal(background.createdTabs.length, 0);
  });
}

test("get_unread_counts combines Facebook notification and Messenger unread counts", async () => {
  const background = await loadBackground({
    bridgeConsentGranted: true,
    tabs: [{ id: 12, url: "https://www.facebook.com/" }, { id: 13, url: "https://www.messenger.com/" }],
    sendMessage(tabId, message) {
      if (message.action === "fb_control_ping") return { ready: true };
      if (message.action === "get_unread_counts") return { result: { notifications: 4, messages: 0, url: "https://www.facebook.com/" } };
      if (message.action === "get_unread_message_count") return { result: { messages: 3, url: "https://www.messenger.com/" } };
      throw new Error(`Unexpected action ${message.action} for tab ${tabId}`);
    }
  });
  const response = await rpc(background, "get_unread_counts");
  assert.deepEqual(JSON.parse(JSON.stringify(response.result)), { notifications: 4, messages: 3, url: "https://www.facebook.com/" });
  assert.equal((await background.chrome.tabs.get(12)).url, "https://www.facebook.com/");
  assert.equal((await background.chrome.tabs.get(13)).url, "https://www.messenger.com/");
});

test("tab removal while loading fails promptly and cleans listeners", async () => {
  const background = await loadBackground({ bridgeConsentGranted: true, createdStatus: "loading" });
  const pending = rpc(background, "list_chats");
  await new Promise((resolve) => setImmediate(resolve));
  background.onRemoved.emit(background.createdTabs[0].id);
  const response = await pending;
  assert.equal(response.error.code, -32002);
  assert.match(response.error.data.detail, /closed while loading/);
  assert.equal(background.onRemoved.size, 0);
  assert.equal(background.onUpdated.size, 0);
});

test("tab load timeout fails closed and cleans listeners", async () => {
  const background = await loadBackground({ bridgeConsentGranted: true, createdStatus: "loading" });
  const response = await rpc(background, "list_chats");
  assert.equal(response.error.code, -32002);
  assert.match(response.error.data.detail, /Timed out/);
  assert.equal(background.onRemoved.size, 0);
  assert.equal(background.onUpdated.size, 0);
});

test("content-script action timeout fails closed", async () => {
  const background = await loadBackground({
    bridgeConsentGranted: true,
    tabs: [{ id: 8, url: "https://www.messenger.com/" }],
    sendMessage(_tabId, message) {
      if (message.action === "fb_control_ping") return { ready: true };
      return new Promise(() => {});
    }
  });
  const response = await rpc(background, "list_contacts");
  assert.equal(response.error.code, -32002);
  assert.match(response.error.data.detail, /Timed out waiting for content-script action list_contacts/);
});
