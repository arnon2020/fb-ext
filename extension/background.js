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

async function prepareTab(route, alwaysCreate = false) {
  let tab = alwaysCreate ? null : await findTargetTab(route.urls);
  if (!tab) tab = await chrome.tabs.create({ url: route.openUrl, active: true });
  if (!tab?.id) throw new Error("Chrome did not return a usable tab");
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
  if (method !== "open_chat") return;
  const hasId = typeof params?.chat_id === "string" && params.chat_id.trim() !== "";
  const hasName = typeof params?.chat_name === "string" && params.chat_name.trim() !== "";
  if (hasId === hasName) throw rpcError(-32602, "open_chat requires exactly one of params.chat_id or params.chat_name");
}

async function dispatch(request) {
  if (!request || request.jsonrpc !== "2.0" || typeof request.method !== "string") {
    throw rpcError(-32600, "Invalid Request");
  }
  const route = METHODS[request.method];
  if (!route) throw rpcError(-32601, `Method not found: ${request.method}`);
  validateParams(request.method, request.params);

  try {
    const tab = await prepareTab(route, route.openOnly);
    if (route.openOnly) return { success: true, tab: { id: tab.id, url: tab.url } };
    const response = await sendContentMessage(tab.id, {
      action: route.action,
      params: request.params || {}
    });
    if (!response) throw new Error("Content script returned no response");
    if (response.error) throw rpcError(response.error.code || -32010, response.error.message, response.error.data);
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
