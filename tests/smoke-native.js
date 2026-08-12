#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { createBridge } = require("../bridge/server");
const WebSocket = globalThis.WebSocket;

const root = path.resolve(__dirname, "..");
const chromeBin = process.env.CHROME_BIN || path.join(os.homedir(), ".cache/puppeteer/chrome/linux-149.0.7827.22/chrome-linux64/chrome");
const extensionId = "bbfgcblmbpkmgpihncnajcpbdnpejpfd";

class Cdp {
  constructor(child) {
    this.child = child; this.id = 1; this.pending = new Map(); this.buffer = Buffer.alloc(0);
    child.stdio[4].on("data", (chunk) => this.data(chunk));
  }
  data(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const end = this.buffer.indexOf(0); if (end < 0) return;
      const message = JSON.parse(this.buffer.subarray(0, end)); this.buffer = this.buffer.subarray(end + 1);
      if (!message.id) continue; const pending = this.pending.get(message.id); if (!pending) continue;
      this.pending.delete(message.id); message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result);
    }
  }
  send(method, params = {}, sessionId) {
    const id = this.id++;
    const message = { id, method, params }; if (sessionId) message.sessionId = sessionId;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.child.stdio[3].write(`${JSON.stringify(message)}\0`); });
  }
}

async function retry(fn, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { try { const value = await fn(); if (value) return value; } catch (_) {} await new Promise((r) => setTimeout(r, 100)); }
  throw new Error("Timed out waiting for Native Messaging bridge");
}

async function main() {
  assert.ok(fs.existsSync(chromeBin), `CfT missing: ${chromeBin}`);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "fb-native-smoke-"));
  const profile = path.join(temp, "profile");
  const hostDir = path.join(profile, "NativeMessagingHosts");
  fs.mkdirSync(hostDir, { recursive: true });
  const installedManifest = path.join(hostDir, "com.fb_control.bridge.json");
  const hostManifest = JSON.parse(fs.readFileSync(path.join(root, "native/com.fb_control.bridge.json")));
  hostManifest.path = path.join(root, "native/host.js");
  fs.writeFileSync(installedManifest, JSON.stringify(hostManifest));

  const bridge = createBridge({ port: 0 });
  await new Promise((resolve, reject) => { bridge.server.once("error", reject); bridge.listen(resolve); });
  const bridgePort = bridge.server.address().port;
  const healthUrl = `http://127.0.0.1:${bridgePort}/health`;
  let chrome;
  let chromeStderr = "";
  try {
    const before = await fetch(healthUrl);
    assert.equal((await before.json()).extensionConnected, false);
    chrome = spawn(chromeBin, ["--headless=new", "--no-sandbox", "--no-proxy-server", "--enable-logging=stderr", "--v=1", "--remote-debugging-pipe", `--user-data-dir=${profile}`, `--disable-extensions-except=${path.join(root, "extension")}`, `--load-extension=${path.join(root, "extension")}`, `chrome-extension://${extensionId}/setup.html`], {
      detached: true, env: { ...process.env, FB_CONTROL_PORT: String(bridgePort) }, stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"]
    });
    chrome.stderr.on("data", (chunk) => { chromeStderr += chunk; });
    const cdp = new Cdp(chrome);
    const page = await retry(async () => (await cdp.send("Target.getTargets")).targetInfos.find((t) => t.url.endsWith("/setup.html")));
    const attached = await cdp.send("Target.attachToTarget", { targetId: page.targetId, flatten: true });
    const setup = await cdp.send("Runtime.evaluate", {
      expression: "(async()=>{document.querySelector('#connect').click();await new Promise(r=>setTimeout(r,1000));return document.querySelector('#status').textContent})()",
      awaitPromise: true, returnByValue: true
    }, attached.sessionId);
    console.log(`Setup: ${setup.result.value}`);
    const health = await retry(async () => { const r = await fetch(healthUrl); const b = await r.json(); return b.extensionConnected ? b : null; });
    assert.equal(health.extensionConnected, true);
    const rpc = await new Promise((resolve, reject) => {
      const client = new WebSocket(`ws://127.0.0.1:${bridgePort}/`);
      client.addEventListener("open", () => client.send(JSON.stringify({ jsonrpc: "2.0", id: "native-smoke", method: "unknown_smoke" })));
      client.addEventListener("message", (event) => { client.close(); resolve(JSON.parse(event.data)); });
      client.addEventListener("error", reject);
    });
    assert.equal(rpc.id, "native-smoke");
    assert.equal(rpc.error.code, -32601);
    console.log(`Chrome: ${spawnSync(chromeBin, ["--version"], { encoding: "utf8" }).stdout.trim()}`);
    console.log(`Health: ${JSON.stringify(health)}`);
    console.log(`RPC: ${JSON.stringify(rpc)}`);
    console.log("Native Messaging smoke passed");
  } catch (error) {
    console.error(`Chrome stderr:\n${chromeStderr}`);
    throw error;
  } finally {
    if (chrome) chrome.kill("SIGTERM");
    await new Promise((resolve) => bridge.close(resolve));
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error.stack); process.exitCode = 1; });
