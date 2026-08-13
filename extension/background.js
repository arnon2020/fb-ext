const NATIVE_HOST = "com.fb_control.bridge";
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 30000;
const TAB_LOAD_TIMEOUT_MS = 15000;
const CONTENT_READY_TIMEOUT_MS = 15000;
const CONTENT_RETRY_MS = 100;
const CONTENT_RESPONSE_TIMEOUT_MS = 30000;

let nativePort;
let reconnectDelay = RECONNECT_MIN_MS;
let reconnectTimer;
let heartbeatTimer;

const METHODS = {
  open_facebook: {
    urls: ["*://*.facebook.com/*"],
    openUrl: "https://www.facebook.com/",
    openOnly: true
  },
  open_messenger: {
    urls: ["*://*.messenger.com/*"],
    openUrl: "https://www.messenger.com/",
    openOnly: true
  },
  read_feed: {
    urls: ["*://*.facebook.com/*"],
    openUrl: "https://www.facebook.com/",
    action: "read_feed"
  },
  read_notifications: {
    urls: ["*://*.facebook.com/*"],
    openUrl: "https://www.facebook.com/notifications/",
    action: "read_notifications",
    navigate: true
  },
  get_unread_counts: {
    urls: ["*://*.facebook.com/*"],
    openUrl: "https://www.facebook.com/",
    action: "get_unread_counts"
  },
  read_profile: {
    urls: ["*://*.facebook.com/*"],
    action: "read_profile",
    buildUrl: (params) => params.profile_url ? normalizedProfileUrl(params.profile_url) : "https://www.facebook.com/me/",
    navigate: true
  },
  react_post: {
    urls: ["*://*.facebook.com/*"],
    action: "react_post",
    buildUrl: (params) => normalizedPostUrl(params.post_url, "react_post"),
    navigate: true
  },
  list_groups: {
    urls: ["*://*.facebook.com/*"],
    openUrl: "https://www.facebook.com/groups/",
    action: "list_groups",
    navigate: true
  },
  read_group_feed: {
    urls: ["*://*.facebook.com/*"],
    action: "read_group_feed",
    buildUrl: (params) => `https://www.facebook.com/groups/${encodeURIComponent(params.group_id.trim())}/`,
    navigate: true
  },
  read_post: {
    urls: ["*://*.facebook.com/*"],
    action: "read_post",
    buildUrl: (params) => normalizedPostUrl(params.post_url),
    navigate: true
  },
  search_in_group: {
    urls: ["*://*.facebook.com/*"],
    action: "search_in_group",
    buildUrl: (params) => `https://www.facebook.com/groups/${encodeURIComponent(params.group_id.trim())}/search/?q=${encodeURIComponent(params.query.trim())}`,
    navigate: true
  },
  search_groups: {
    urls: ["*://*.facebook.com/*"],
    action: "search_groups",
    buildUrl: (params) => `https://www.facebook.com/search/groups/?q=${encodeURIComponent(params.query.trim())}`,
    navigate: true
  },
  join_group: {
    urls: ["*://*.facebook.com/*"],
    action: "join_group",
    buildUrl: (params) => params.group_id
      ? `https://www.facebook.com/groups/${encodeURIComponent(params.group_id.trim())}/`
      : normalizedGroupUrl(params.group_url),
    navigate: true
  },
  create_post: {
    urls: ["*://*.facebook.com/*"],
    action: "create_post",
    buildUrl: (params) => params.target === "feed"
      ? "https://www.facebook.com/"
      : `https://www.facebook.com/groups/${encodeURIComponent(params.group_id.trim())}/`,
    navigate: true
  },
  comment_post: {
    urls: ["*://*.facebook.com/*"],
    action: "comment_post",
    buildUrl: (params) => normalizedPostUrl(params.post_url, "comment_post"),
    navigate: true
  },
  list_chats: {
    urls: ["*://*.messenger.com/*"],
    openUrl: "https://www.messenger.com/",
    action: "list_chats"
  },
  list_contacts: {
    urls: ["*://*.messenger.com/*"],
    openUrl: "https://www.messenger.com/",
    action: "list_contacts"
  },
  open_chat: {
    urls: ["*://*.messenger.com/*"],
    openUrl: "https://www.messenger.com/",
    action: "open_chat"
  },
  read_chat: {
    urls: ["*://*.messenger.com/*"],
    openUrl: "https://www.messenger.com/",
    action: "read_chat"
  },
  send_reply: {
    urls: ["*://*.messenger.com/*"],
    openUrl: "https://www.messenger.com/",
    action: "send_reply"
  }
};

function rpcError(code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return error;
}

async function findTargetTab(urls) {
  const tabs = await chrome.tabs.query({ url: urls });
  if (!tabs.length) return null;
  return tabs.find((tab) => tab.active && tab.id) ||
    tabs.find((tab) => tab.id) || null;
}

function waitForTabComplete(tabId, timeoutMs = TAB_LOAD_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, tab) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      error ? reject(error) : resolve(tab);
    };
    const onUpdated = (updatedId, changeInfo, tab) => {
      if (updatedId === tabId && (changeInfo.status === "complete" || tab?.status === "complete")) finish(null, tab);
    };
    const onRemoved = (removedId) => {
      if (removedId === tabId) finish(new Error("Browser tab was closed while loading"));
    };
    const timer = setTimeout(() => finish(new Error("Timed out waiting for browser tab to finish loading")), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.get(tabId).then(
      (tab) => { if (tab.status === "complete") finish(null, tab); },
      (error) => finish(error)
    );
  });
}

async function waitForContentReady(tabId, timeoutMs = CONTENT_READY_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await chrome.tabs.sendMessage(tabId, { action: "fb_control_ping" });
      if (response?.ready === true) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, CONTENT_RETRY_MS));
  }
  throw new Error(`Timed out waiting for the page content script${lastError ? `: ${lastError.message || lastError}` : ""}`);
}

async function prepareTab(route, params = {}, alwaysCreate = false) {
  const targetUrl = route.buildUrl ? route.buildUrl(params) : route.openUrl;
  let tab = alwaysCreate ? null : await findTargetTab(route.urls);
  if (!tab) tab = await chrome.tabs.create({ url: targetUrl, active: true });
  if (!tab?.id) throw new Error("Chrome did not return a usable tab");
  if (route.navigate && targetUrl) {
    tab = await chrome.tabs.update(tab.id, { url: targetUrl, active: true });
  }
  tab = await waitForTabComplete(tab.id);
  await waitForContentReady(tab.id);
  return tab;
}

function sendContentMessage(tabId, message, timeoutMs = CONTENT_RESPONSE_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for content-script action ${message.action}`)), timeoutMs);
    chrome.tabs.sendMessage(tabId, message).then(
      (response) => { clearTimeout(timer); resolve(response); },
      (error) => { clearTimeout(timer); reject(error); }
    );
  });
}

function validateParams(method, params) {
  if (params !== undefined && (params === null || typeof params !== "object" || Array.isArray(params))) {
    throw rpcError(-32602, `${method} params must be an object`);
  }
  if (method === "open_chat") {
    const hasId = typeof params?.chat_id === "string" && params.chat_id.trim() !== "";
    const hasName = typeof params?.chat_name === "string" && params.chat_name.trim() !== "";
    if (hasId === hasName) throw rpcError(-32602, "open_chat requires exactly one of params.chat_id or params.chat_name");
  }
  if (["read_group_feed", "search_in_group"].includes(method)) {
    if (typeof params?.group_id !== "string" || !/^[\w.-]+$/u.test(params.group_id.trim())) {
      throw rpcError(-32602, `${method} requires a valid params.group_id`);
    }
  }
  if (method === "search_in_group" && (typeof params?.query !== "string" || !params.query.trim())) {
    throw rpcError(-32602, "search_in_group requires a non-empty params.query");
  }
  if (method === "search_groups" && (typeof params?.query !== "string" || !params.query.trim())) {
    throw rpcError(-32602, "search_groups requires a non-empty params.query");
  }
  if (method === "join_group") {
    const hasId = typeof params?.group_id === "string" && params.group_id.trim() !== "";
    const hasUrl = typeof params?.group_url === "string" && params.group_url.trim() !== "";
    if (hasId === hasUrl) throw rpcError(-32602, "join_group requires exactly one of params.group_id or params.group_url");
    if (hasId && !/^[\w.-]+$/u.test(params.group_id.trim())) throw rpcError(-32602, "join_group requires a valid params.group_id");
    if (hasUrl) normalizedGroupUrl(params.group_url);
    if (params?.confirm !== true) throw rpcError(-32602, "join_group requires explicit params.confirm=true");
  }
  if (method === "create_post") {
    const isFeed = params?.target === "feed";
    const isGroup = params?.target === "group";
    const hasGroup = typeof params?.group_id === "string" && params.group_id.trim() !== "";
    if (!isFeed && !isGroup) throw rpcError(-32602, "create_post requires params.target to be 'feed' or 'group'");
    if (isFeed && hasGroup) throw rpcError(-32602, "create_post target='feed' must not include params.group_id");
    if (isGroup && (!hasGroup || !/^[\w.-]+$/u.test(params.group_id.trim()))) {
      throw rpcError(-32602, "create_post target='group' requires a valid params.group_id");
    }
    if (params?.link !== undefined) normalizedHttpUrl(params.link, method);
    validateConfirmedText(method, params);
  }
  if (method === "comment_post") {
    normalizedPostUrl(params?.post_url, method);
    validateConfirmedText(method, params);
  }
  if (method === "read_post") normalizedPostUrl(params?.post_url);
  if (method === "read_profile" && params?.profile_url !== undefined) normalizedProfileUrl(params.profile_url);
  if (method === "react_post") {
    normalizedPostUrl(params?.post_url, "react_post");
    const allowed = ["like", "love", "haha", "wow", "sad", "angry"];
    if (typeof params?.type !== "string" || !allowed.includes(params.type.trim().toLowerCase())) {
      throw rpcError(-32602, `react_post requires params.type to be one of: ${allowed.join(", ")}`);
    }
    if (params?.confirm !== true) throw rpcError(-32602, "react_post requires explicit params.confirm=true");
  }
}

function validateConfirmedText(method, params) {
  if (typeof params?.text !== "string" || !params.text.trim()) {
    throw rpcError(-32602, `${method} requires non-empty params.text`);
  }
  if (params.text.length > 10000) throw rpcError(-32602, `${method} params.text is too long`);
  if (params?.confirm !== true) throw rpcError(-32602, `${method} requires explicit params.confirm=true`);
}

function normalizedHttpUrl(value, method) {
  if (typeof value !== "string" || !value.trim()) throw rpcError(-32602, `${method} requires params.link to be a non-empty HTTP(S) URL when supplied`);
  try {
    const url = new URL(value.trim());
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("not HTTP(S)");
    url.hash = "";
    return url.href;
  } catch (_error) {
    throw rpcError(-32602, `${method} requires params.link to be a valid HTTP(S) URL when supplied`);
  }
}

function normalizedProfileUrl(value) {
  if (typeof value !== "string" || !value.trim()) throw rpcError(-32602, "read_profile requires a non-empty params.profile_url when supplied");
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || !/(^|\.)facebook\.com$/i.test(url.hostname)) throw new Error("not Facebook HTTPS");
    const usernamePath = /^\/(?:me|[\w.-]+)\/?$/u.test(url.pathname);
    const numericProfile = /^\/profile\.php$/i.test(url.pathname) && /^\d+$/.test(url.searchParams.get("id") || "");
    if ((!usernamePath && !numericProfile) || /^(?:groups|events|marketplace|watch|reel|notifications|search)$/i.test(url.pathname.split("/")[1])) {
      throw new Error("not a profile URL");
    }
    url.hash = "";
    return url.href;
  } catch (_error) {
    throw rpcError(-32602, "read_profile requires a valid Facebook profile URL");
  }
}

function normalizedGroupUrl(value) {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || !/(^|\.)facebook\.com$/i.test(url.hostname)) throw new Error("not Facebook HTTPS");
    const match = url.pathname.match(/^\/groups\/([\w.-]+)\/?$/u);
    if (!match) throw new Error("not a group URL");
    return `https://www.facebook.com/groups/${match[1]}/`;
  } catch (_error) {
    throw rpcError(-32602, "join_group requires a valid Facebook group URL");
  }
}

function normalizedPostUrl(value, method = "read_post") {
  if (typeof value !== "string" || !value.trim()) throw rpcError(-32602, `${method} requires params.post_url`);
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || !/(^|\.)facebook\.com$/i.test(url.hostname)) throw new Error("not Facebook HTTPS");
    if (!/(?:\/posts\/|\/permalink\/|story_fbid=|\/videos\/|\/reel\/)/i.test(`${url.pathname}${url.search}`)) {
      throw new Error("not a Facebook post URL");
    }
    url.hash = "";
    return url.href;
  } catch (_error) {
    throw rpcError(-32602, `${method} requires a valid Facebook post URL`);
  }
}

async function dispatch(request) {
  if (!request || request.jsonrpc !== "2.0" || typeof request.method !== "string") {
    throw rpcError(-32600, "Invalid Request");
  }
  const route = METHODS[request.method];
  if (!route) throw rpcError(-32601, `Method not found: ${request.method}`);
  validateParams(request.method, request.params);

  try {
    const tab = await prepareTab(route, request.params || {}, route.openOnly);
    if (route.openOnly) return { success: true, tab: { id: tab.id, url: tab.url } };
    const response = await sendContentMessage(tab.id, {
      action: route.action,
      params: request.params || {}
    });
    if (!response) throw new Error("Content script returned no response");
    if (response.error) throw rpcError(response.error.code || -32010, response.error.message, response.error.data);
    if (request.method === "get_unread_counts") {
      const messengerTab = await prepareTab({
        urls: ["*://*.messenger.com/*"],
        openUrl: "https://www.messenger.com/"
      });
      const messengerResponse = await sendContentMessage(messengerTab.id, { action: "get_unread_message_count", params: {} });
      if (!messengerResponse?.result || !Number.isFinite(messengerResponse.result.messages)) {
        throw new Error("Messenger content script returned no unread message count");
      }
      return { ...response.result, messages: messengerResponse.result.messages };
    }
    return response.result;
  } catch (error) {
    if (error && typeof error.code === "number") throw error;
    throw rpcError(-32002, "Unable to communicate with the page", {
      detail: error instanceof Error ? error.message : String(error)
    });
  }
}

async function onNativeMessage(request) {
  if (request.id === undefined) return;
  try {
    const result = await dispatch(request);
    nativePort?.postMessage({ jsonrpc: "2.0", id: request.id, result });
  } catch (error) {
    const normalized = error && typeof error.code === "number"
      ? error
      : rpcError(-32603, "Internal error", String(error));
    nativePort?.postMessage({ jsonrpc: "2.0", id: request.id ?? null, error: normalized });
  }
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connect, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
}

function connect() {
  if (nativePort) return;
  let port;
  try {
    port = chrome.runtime.connectNative(NATIVE_HOST);
    nativePort = port;
  } catch (_error) {
    return scheduleReconnect();
  }
  port.onMessage.addListener((message) => {
    reconnectDelay = RECONNECT_MIN_MS;
    onNativeMessage(message);
  });
  port.onDisconnect.addListener(() => {
    if (nativePort !== port) return;
    console.error("Native bridge disconnected", chrome.runtime.lastError?.message || "unknown reason");
    nativePort = undefined;
    clearInterval(heartbeatTimer);
    scheduleReconnect();
  });
  heartbeatTimer = setInterval(() => {
    if (nativePort === port) port.postMessage({ jsonrpc: "2.0", method: "extension_heartbeat" });
  }, 20000);
}

async function connectIfAuthorized() {
  const { bridgeConsentGranted = false } = await chrome.storage.local.get("bridgeConsentGranted");
  if (bridgeConsentGranted) connect();
}

chrome.runtime.onMessage.addListener(async (message) => {
  if (message?.type !== "bridge_connect") return;
  await chrome.storage.local.set({ bridgeConsentGranted: true });
  if (nativePort) {
    const oldPort = nativePort;
    nativePort = undefined;
    clearInterval(heartbeatTimer);
    oldPort.disconnect();
  }
  clearTimeout(reconnectTimer);
  connect();
});

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") {
    chrome.runtime.openOptionsPage();
    return;
  }
  connectIfAuthorized();
});
chrome.runtime.onStartup.addListener(connectIfAuthorized);
connectIfAuthorized();
