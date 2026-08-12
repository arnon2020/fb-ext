"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../extension/background.js"), "utf8");

async function loadBackground(bridgeConsentGranted) {
  const sockets = [];
  class MockWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = MockWebSocket.CONNECTING;
      sockets.push(this);
    }
    addEventListener() {}
  }
  const listeners = {};
  const chrome = {
    runtime: {
      onInstalled: { addListener(listener) { listeners.installed = listener; } },
      onMessage: { addListener(listener) { listeners.message = listener; } },
      onStartup: { addListener(listener) { listeners.startup = listener; } },
      openOptionsPage() {}
    },
    storage: {
      local: {
        async get() { return { bridgeConsentGranted }; },
        async set(value) { bridgeConsentGranted = value.bridgeConsentGranted; }
      }
    },
    tabs: {}
  };
  vm.runInNewContext(source, {
    WebSocket: MockWebSocket,
    chrome,
    clearInterval() {},
    clearTimeout() {},
    console,
    setInterval() { return 1; },
    setTimeout() { return 1; }
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { listeners, sockets };
}

test("service-worker evaluation reconnects only after persisted consent", async () => {
  const denied = await loadBackground(false);
  assert.equal(denied.sockets.length, 0);

  const approved = await loadBackground(true);
  assert.equal(approved.sockets.length, 1);
  assert.equal(approved.sockets[0].url, "ws://127.0.0.1:19850/extension");
});

test("successful setup message persists consent before connecting", async () => {
  const background = await loadBackground(false);
  await background.listeners.message({ type: "bridge_connect" });
  assert.equal(background.sockets.length, 1);
});
