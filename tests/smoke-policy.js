#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { createBridge } = require("../bridge/server");

const root = path.resolve(__dirname, "..");
const sourceChrome = path.dirname(process.env.CHROME_BIN || path.join(os.homedir(), ".cache/puppeteer/chrome/linux-149.0.7827.22/chrome-linux64/chrome"));
const extensionId = "bbfgcblmbpkmgpihncnajcpbdnpejpfd";
const policyDir = "/etc/opt/chrome_for_testing/policies/managed";
const policyFile = `${policyDir}/fb-control-loopback-smoke.json`;

function sudo(args, input) {
  const result = spawnSync("sudo", ["-n", ...args], { input, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`sudo ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout;
}

async function retry(label, operation, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try { const value = await operation(); if (value) return value; } catch (error) { lastError = error; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${label} timed out${lastError ? `: ${lastError.message}` : ""}`);
}

class Cdp {
  constructor(url) {
    this.socket = new WebSocket(url); this.id = 1; this.pending = new Map();
    this.socket.onmessage = ({ data }) => { const message = JSON.parse(data); const pending = this.pending.get(message.id); if (!pending) return; this.pending.delete(message.id); message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result); };
  }
  async open() { await new Promise((resolve, reject) => { this.socket.onopen = resolve; this.socket.onerror = reject; }); }
  send(method, params = {}, sessionId) {
    const id = this.id++; const message = { id, method, params }; if (sessionId) message.sessionId = sessionId;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.socket.send(JSON.stringify(message)); });
  }
  close() { this.socket.close(); }
}

async function main() {
  assert.ok(fs.existsSync(path.join(sourceChrome, "chrome")), "Chrome for Testing distribution not found");
  assert.equal(spawnSync("sudo", ["-n", "true"]).status, 0, "passwordless sudo is required for the isolated policy smoke");
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fb-policy-smoke-"));
  const chromeDir = path.join(temporaryRoot, "chrome");
  const extensionDir = path.join(temporaryRoot, "extension");
  const profile = path.join(temporaryRoot, "profile");
  let policyCreated = false;
  let chrome;
  let bridge;
  let cdp;
  let stderr = "";
  try {
    if (spawnSync("sudo", ["-n", "test", "-e", policyFile]).status === 0) throw new Error(`Refusing to overwrite ${policyFile}`);
    fs.cpSync(sourceChrome, chromeDir, { recursive: true });
    fs.cpSync(path.join(root, "extension"), extensionDir, { recursive: true });
    fs.mkdirSync(profile);
    const manifestPath = path.join(extensionDir, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath));
    manifest.host_permissions.push("ws://127.0.0.1/*");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));

    bridge = createBridge({ port: 0 });
    await new Promise((resolve, reject) => { bridge.server.once("error", reject); bridge.listen(resolve); });
    const bridgePort = bridge.server.address().port;
    const healthUrl = `http://127.0.0.1:${bridgePort}/health`;
    fs.writeFileSync(path.join(extensionDir, "background.js"), `
const socket = new WebSocket("ws://127.0.0.1:${bridgePort}/extension");
socket.onmessage = ({data}) => { const request = JSON.parse(data); if (request.id !== undefined) socket.send(JSON.stringify({jsonrpc:"2.0",id:request.id,error:{code:-32601,message:"Method not found: "+request.method}})); };\n`);

    sudo(["mkdir", "-p", policyDir]);
    sudo(["tee", policyFile], JSON.stringify({ LoopbackNetworkAllowedForUrls: [`chrome-extension://${extensionId}`] }));
    policyCreated = true;
    sudo(["chown", "-R", "nobody:nogroup", temporaryRoot]);

    chrome = spawn("sudo", ["-n", "-u", "nobody", "env", `XDG_CONFIG_HOME=${temporaryRoot}/config`, `XDG_CACHE_HOME=${temporaryRoot}/cache`, path.join(chromeDir, "chrome"),
      "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-breakpad", "--disable-crash-reporter", "--noerrdialogs", "--no-proxy-server", "--remote-debugging-port=0", `--user-data-dir=${profile}`, `--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`, "about:blank"],
    { detached: true, stdio: ["ignore", "ignore", "pipe"] });
    chrome.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-20000); });

    const portFile = path.join(profile, "DevToolsActivePort");
    const portData = await retry("DevToolsActivePort", () => {
      const result = spawnSync("sudo", ["-n", "cat", portFile], { encoding: "utf8" });
      return result.status === 0 ? result.stdout.trim().split("\n") : null;
    });
    cdp = new Cdp(`ws://127.0.0.1:${portData[0]}${portData[1]}`);
    await cdp.open();
    const exactPolicy = JSON.parse(sudo(["cat", policyFile]));
    assert.deepEqual(exactPolicy, { LoopbackNetworkAllowedForUrls: [`chrome-extension://${extensionId}`] });

    const health = await retry("policy-authorized extension connection", async () => { const response = await fetch(healthUrl); const body = await response.json(); return body.extensionConnected ? body : null; });
    const rpc = await new Promise((resolve, reject) => {
      const client = new WebSocket(`ws://127.0.0.1:${bridgePort}/`);
      client.onopen = () => client.send(JSON.stringify({ jsonrpc: "2.0", id: "policy-smoke", method: "unknown_smoke" }));
      client.onmessage = ({ data }) => { client.close(); resolve(JSON.parse(data)); };
      client.onerror = reject;
    });
    assert.equal(rpc.id, "policy-smoke"); assert.equal(rpc.error.code, -32601);
    console.log(`Policy: LoopbackNetworkAllowedForUrls=chrome-extension://${extensionId}`);
    console.log("Managed policy file: exact key and extension origin active");
    console.log(`Health: ${JSON.stringify(health)}`);
    console.log(`RPC: ${JSON.stringify(rpc)}`);
    console.log("Managed loopback policy smoke passed");
  } finally {
    cdp?.close();
    if (chrome?.pid) { try { process.kill(-chrome.pid, "SIGTERM"); } catch (_) {} }
    if (bridge) await new Promise((resolve) => bridge.close(resolve));
    if (policyCreated) sudo(["rm", "-f", policyFile]);
    sudo(["rm", "-rf", temporaryRoot]);
  }
}

main().catch((error) => { console.error(error.stack); process.exitCode = 1; });
