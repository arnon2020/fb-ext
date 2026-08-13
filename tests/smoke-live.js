#!/usr/bin/env node
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createBridge } = require("../bridge/server");
const { requireLiveSmokeConfig } = require("./live-smoke-config");
const { runSelfChatSequence } = require("./live-smoke-runner");

// Hard gate: validate every safety input before copying a profile or launching Chrome.
const config = requireLiveSmokeConfig();
const root = path.resolve(__dirname, "..");
const chromeBin = process.env.CHROME_BIN || path.join(os.homedir(), ".cache/puppeteer/chrome/linux-149.0.7827.22/chrome-linux64/chrome");
const extensionId = "bbfgcblmbpkmgpihncnajcpbdnpejpfd";

class Cdp {
  constructor(child) { this.child = child; this.id = 1; this.pending = new Map(); this.buffer = Buffer.alloc(0); child.stdio[4].on("data", chunk => this.data(chunk)); }
  data(chunk) { this.buffer = Buffer.concat([this.buffer, chunk]); for (;;) { const end = this.buffer.indexOf(0); if (end < 0) return; const message = JSON.parse(this.buffer.subarray(0, end)); this.buffer = this.buffer.subarray(end + 1); const pending = this.pending.get(message.id); if (!pending) continue; this.pending.delete(message.id); message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result); } }
  send(method, params = {}, sessionId) { const id = this.id++; const message = { id, method, params }; if (sessionId) message.sessionId = sessionId; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.child.stdio[3].write(JSON.stringify(message) + "\0"); }); }
}
async function retry(label, operation, timeout = 20000) { const deadline = Date.now() + timeout; while (Date.now() < deadline) { try { const value = await operation(); if (value) return value; } catch (_) {} await new Promise(resolve => setTimeout(resolve, 100)); } throw new Error(label + " timed out"); }
function bridgeRpc(port, method, params) { return new Promise((resolve, reject) => { const id = `${method}-${Date.now()}-${Math.random()}`; const socket = new WebSocket(`ws://127.0.0.1:${port}/`); const timer = setTimeout(() => { socket.close(); reject(new Error(method + " timed out")); }, 30000); socket.onopen = () => socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })); socket.onmessage = ({ data }) => { clearTimeout(timer); socket.close(); const response = JSON.parse(data); response.error ? reject(new Error(`${method}: ${response.error.message}`)) : resolve(response.result); }; socket.onerror = reject; }); }

async function main() {
  assert.ok(fs.existsSync(chromeBin), "Chrome for Testing not found");
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fb-live-smoke-"));
  const profile = path.join(temporaryRoot, "profile");
  let bridge; let chrome;
  try {
    fs.cpSync(config.profileDir, profile, { recursive: true });
    const hostDir = path.join(profile, "NativeMessagingHosts");
    fs.mkdirSync(hostDir, { recursive: true });
    const hostManifest = JSON.parse(fs.readFileSync(path.join(root, "native/com.fb_control.bridge.json")));
    hostManifest.path = path.join(root, "native/host.js");
    fs.writeFileSync(path.join(hostDir, "com.fb_control.bridge.json"), JSON.stringify(hostManifest));
    bridge = createBridge({ port: 0 });
    await new Promise((resolve, reject) => { bridge.server.once("error", reject); bridge.listen(resolve); });
    const bridgePort = bridge.server.address().port;
    chrome = spawn(chromeBin, ["--headless=new", "--no-sandbox", "--no-proxy-server", "--remote-debugging-pipe", `--user-data-dir=${profile}`, `--disable-extensions-except=${path.join(root, "extension")}`, `--load-extension=${path.join(root, "extension")}`, `chrome-extension://${extensionId}/setup.html`], { env: { ...process.env, FB_CONTROL_PORT: String(bridgePort) }, stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
    const cdp = new Cdp(chrome);
    const setup = await retry("extension setup", async () => (await cdp.send("Target.getTargets")).targetInfos.find(target => target.url.endsWith("/setup.html")));
    const attached = await cdp.send("Target.attachToTarget", { targetId: setup.targetId, flatten: true });
    await cdp.send("Runtime.evaluate", { expression: "document.querySelector('#connect').click()" }, attached.sessionId);
    await retry("native bridge", async () => (await (await fetch(`http://127.0.0.1:${bridgePort}/health`)).json()).extensionConnected);
    const nonce = `FB_SELF_SMOKE_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    await runSelfChatSequence((method, params) => bridgeRpc(bridgePort, method, params), config, nonce);
    console.log(`Live self-chat smoke passed for exact configured id ${config.selfChatId}; nonce ${nonce} was read back`);
  } finally {
    if (chrome) chrome.kill("SIGTERM");
    if (bridge) await Promise.race([new Promise(resolve => bridge.close(resolve)), new Promise(resolve => setTimeout(resolve, 1000))]);
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
