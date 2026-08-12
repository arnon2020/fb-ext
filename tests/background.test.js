"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../extension/background.js"), "utf8");

async function loadBackground(bridgeConsentGranted) {
  const ports = [];
  const listeners = {};
  const chrome = {
    runtime: {
      onInstalled: { addListener(listener) { listeners.installed = listener; } },
      onMessage: { addListener(listener) { listeners.message = listener; } },
      onStartup: { addListener(listener) { listeners.startup = listener; } },
      openOptionsPage() {},
      connectNative(name) {
        const port = {
          name,
          disconnect() {},
          onDisconnect: { addListener(listener) { port.disconnectListener = listener; } },
          onMessage: { addListener(listener) { port.messageListener = listener; } },
          postMessage() {}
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
    tabs: {}
  };
  vm.runInNewContext(source, {
    chrome,
    clearInterval() {},
    clearTimeout() {},
    console,
    setInterval() { return 1; },
    setTimeout() { return 1; }
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { listeners, ports };
}

test("service-worker evaluation reconnects only after persisted consent", async () => {
  const denied = await loadBackground(false);
  assert.equal(denied.ports.length, 0);

  const approved = await loadBackground(true);
  assert.equal(approved.ports.length, 1);
  assert.equal(approved.ports[0].name, "com.fb_control.bridge");
});

test("successful setup message persists consent before connecting", async () => {
  const background = await loadBackground(false);
  await background.listeners.message({ type: "bridge_connect" });
  assert.equal(background.ports.length, 1);
});
