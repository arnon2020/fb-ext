const BRIDGE_URL = "ws://127.0.0.1:19850/extension";
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 30000;

let socket;
let reconnectDelay = RECONNECT_MIN_MS;
let reconnectTimer;
let heartbeatTimer;

const METHODS = {
  read_feed: {
    urls: ["*://*.facebook.com/*"],
    action: "read_feed"
  },
  list_chats: {
    urls: ["*://*.messenger.com/*"],
    action: "list_chats"
  },
  read_chat: {
    urls: ["*://*.messenger.com/*"],
    action: "read_chat"
  },
  send_reply: {
    urls: ["*://*.messenger.com/*"],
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

async function dispatch(request) {
  if (!request || request.jsonrpc !== "2.0" || typeof request.method !== "string") {
    throw rpcError(-32600, "Invalid Request");
  }
  const route = METHODS[request.method];
  if (!route) throw rpcError(-32601, `Method not found: ${request.method}`);

  const tab = await findTargetTab(route.urls);
  if (!tab) {
    throw rpcError(-32001, "No matching browser tab is open", { urls: route.urls });
  }

  try {
    const response = await chrome.tabs.sendMessage(tab.id, {
      action: route.action,
      params: request.params || {}
    });
    if (!response) throw new Error("Content script returned no response");
    if (response.error) throw rpcError(response.error.code || -32010, response.error.message, response.error.data);
    return response.result;
  } catch (error) {
    if (error && typeof error.code === "number") throw error;
    throw rpcError(-32002, "Unable to communicate with the page", {
      tabId: tab.id,
      detail: error instanceof Error ? error.message : String(error)
    });
  }
}

async function onSocketMessage(event) {
  let request;
  try {
    request = JSON.parse(event.data);
  } catch (_error) {
    socket?.send(JSON.stringify({ jsonrpc: "2.0", id: null, error: rpcError(-32700, "Parse error") }));
    return;
  }

  if (request.id === undefined) return;
  try {
    const result = await dispatch(request);
    socket?.send(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
  } catch (error) {
    const normalized = error && typeof error.code === "number"
      ? error
      : rpcError(-32603, "Internal error", String(error));
    socket?.send(JSON.stringify({ jsonrpc: "2.0", id: request.id ?? null, error: normalized }));
  }
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connect, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
}

function connect() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
  socket = new WebSocket(BRIDGE_URL);
  socket.addEventListener("open", () => {
    reconnectDelay = RECONNECT_MIN_MS;
    clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ jsonrpc: "2.0", method: "extension_heartbeat" }));
      }
    }, 20000);
  });
  socket.addEventListener("message", onSocketMessage);
  socket.addEventListener("close", () => {
    clearInterval(heartbeatTimer);
    scheduleReconnect();
  });
  socket.addEventListener("error", () => socket.close());
}

async function connectIfAuthorized() {
  const { bridgeConsentGranted = false } = await chrome.storage.local.get("bridgeConsentGranted");
  if (bridgeConsentGranted) connect();
}

chrome.runtime.onMessage.addListener(async (message) => {
  if (message?.type !== "bridge_connect") return;
  await chrome.storage.local.set({ bridgeConsentGranted: true });
  if (socket) {
    socket.close();
    socket = undefined;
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
