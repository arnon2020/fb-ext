#!/usr/bin/env node
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { createBridge } = require("../bridge/server");
const root = path.resolve(__dirname, "..");
const sourceChrome = path.dirname(process.env.CHROME_BIN || path.join(os.homedir(), ".cache/puppeteer/chrome/linux-149.0.7827.22/chrome-linux64/chrome"));
const extensionId = "bbfgcblmbpkmgpihncnajcpbdnpejpfd";

class Cdp {
  constructor(url) {
    this.socket = new WebSocket(url); this.id = 1; this.pending = new Map();
    this.socket.onmessage = ({ data }) => {
      const message = JSON.parse(data); const pending = this.pending.get(message.id); if (!pending) return;
      this.pending.delete(message.id); message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result);
    };
  }
  async open() { await new Promise((resolve, reject) => { this.socket.onopen = resolve; this.socket.onerror = reject; }); }
  send(method, params = {}, sessionId) {
    const id = this.id++; const message = { id, method, params }; if (sessionId) message.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify(message));
    });
  }
  close() { this.socket.close(); }
}
function sudo(args) {
  const result = spawnSync("sudo", ["-n", ...args], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`sudo ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout;
}
async function retry(label, operation, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { const value = await operation(); if (value) return value; } catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(label + " timed out");
}
function fixtureServer() {
  return http.createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    if (request.url.startsWith("/facebook")) {
      response.end("<!doctype html><main><article role='article'><h2><a role='link'>Fixture Author</a></h2><div data-ad-rendering-role='story_message'>Deterministic fixture post</div><a href='https://www.facebook.com/posts/fixture-1'><time datetime='2026-08-13T00:00:00Z'>now</time></a></article></main>");
      return;
    }
    response.end("<!doctype html><div data-pagelet='MWChatList'><div role='row'><a id='alice' href='/messenger/t/1001'><span dir='auto'>Alice Fixture</span><span dir='auto'>Preview</span></a></div></div><main role='main'><div id='messages' data-scope='messages_table'><div data-message-id='m-fixture' aria-label='Alice Fixture: Hello fixture'><div dir='auto'>Hello fixture</div></div></div></main><script>document.querySelector('#alice').addEventListener('click',event=>{event.preventDefault();history.pushState({},'',event.currentTarget.href);event.currentTarget.setAttribute('aria-current','page');const old=document.querySelector('#messages');const next=old.cloneNode(true);old.replaceWith(next);});</script>");
  });
}
function rpc(port, method, params, id) {
  return new Promise((resolve, reject) => {
    const client = new WebSocket("ws://127.0.0.1:" + port + "/");
    const timer = setTimeout(() => { client.close(); reject(new Error(method + " timed out")); }, 20000);
    client.onopen = () => client.send(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }));
    client.onmessage = ({ data }) => { clearTimeout(timer); client.close(); resolve(JSON.parse(data)); };
    client.onerror = reject;
  });
}
async function main() {
  const stage = value => fs.writeSync(2, "smoke:auto-open stage=" + value + "\n");
  assert.ok(fs.existsSync(path.join(sourceChrome, "chrome")), "CfT distribution missing: " + sourceChrome);
  assert.equal(spawnSync("sudo", ["-n", "true"]).status, 0, "passwordless sudo is required for isolated smoke");
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fb-auto-open-smoke-"));
  const profile = path.join(temporaryRoot, "profile");
  const extensionDir = path.join(temporaryRoot, "extension");
  const chromeDir = path.join(temporaryRoot, "chrome");
  const nativeDir = path.join(temporaryRoot, "native");
  const bridgeDir = path.join(temporaryRoot, "bridge");
  const hostDir = path.join(profile, "NativeMessagingHosts");
  const fixtures = fixtureServer();
  let chrome; let bridge; let cdp; let chromeStderr = "";
  try {
    stage("fixture-start");
    await new Promise((resolve, reject) => { fixtures.once("error", reject); fixtures.listen(0, "127.0.0.1", resolve); });
    const fixturePort = fixtures.address().port;
    bridge = createBridge({ port: 0 });
    await new Promise((resolve, reject) => { bridge.server.once("error", reject); bridge.listen(resolve); });
    const bridgePort = bridge.server.address().port;
    stage("bridge-ready");
    fs.cpSync(sourceChrome, chromeDir, { recursive: true });
    fs.cpSync(path.join(root, "extension"), extensionDir, { recursive: true });
    fs.mkdirSync(nativeDir);
    fs.mkdirSync(bridgeDir);
    fs.cpSync(path.join(root, "native/host.js"), path.join(nativeDir, "host.js"));
    fs.cpSync(path.join(root, "bridge/server.js"), path.join(bridgeDir, "server.js"));
    const manifestPath = path.join(extensionDir, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath));
    manifest.host_permissions.push("http://127.0.0.1:" + fixturePort + "/*");
    manifest.content_scripts = [
      { matches: ["http://127.0.0.1:" + fixturePort + "/facebook*"], js: ["facebook-content.js"], run_at: "document_idle" },
      { matches: ["http://127.0.0.1:" + fixturePort + "/messenger*"], js: ["messenger-content.js"], run_at: "document_idle" }
    ];
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const backgroundPath = path.join(extensionDir, "background.js");
    let background = fs.readFileSync(backgroundPath, "utf8");
    background = background.replaceAll('["*://*.facebook.com/*"]', '["http://127.0.0.1:' + fixturePort + '/facebook*"]');
    background = background.replaceAll('["*://*.messenger.com/*"]', '["http://127.0.0.1:' + fixturePort + '/messenger*"]');
    background = background.replaceAll('"https://www.facebook.com/"', '"http://127.0.0.1:' + fixturePort + '/facebook"');
    background = background.replaceAll('"https://www.messenger.com/"', '"http://127.0.0.1:' + fixturePort + '/messenger"');
    background = background.replace("const CONTENT_RESPONSE_TIMEOUT_MS = 30000;", "const CONTENT_RESPONSE_TIMEOUT_MS = 5000;");
    fs.writeFileSync(backgroundPath, background);
    fs.mkdirSync(hostDir, { recursive: true });
    const hostManifest = JSON.parse(fs.readFileSync(path.join(root, "native/com.fb_control.bridge.json")));
    hostManifest.path = path.join(nativeDir, "host.js");
    fs.writeFileSync(path.join(hostDir, "com.fb_control.bridge.json"), JSON.stringify(hostManifest));
    fs.chmodSync(path.join(nativeDir, "host.js"), 0o755);
    sudo(["chown", "-R", "nobody:nogroup", temporaryRoot]);
    chrome = spawn("sudo", ["-n", "-u", "nobody", "env", `XDG_CONFIG_HOME=${temporaryRoot}/config`, `XDG_CACHE_HOME=${temporaryRoot}/cache`, `FB_CONTROL_PORT=${bridgePort}`, path.join(chromeDir, "chrome"), "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-breakpad", "--disable-crash-reporter", "--noerrdialogs", "--no-proxy-server", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--disable-extensions-except=" + extensionDir, "--load-extension=" + extensionDir, "chrome-extension://" + extensionId + "/setup.html"], {
      detached: true, stdio: ["ignore", "ignore", "pipe"]
    });
    chrome.stderr.on("data", chunk => { chromeStderr = (chromeStderr + chunk).slice(-20000); });
    const portFile = path.join(profile, "DevToolsActivePort");
    const portData = await retry("DevToolsActivePort", () => {
      const result = spawnSync("sudo", ["-n", "cat", portFile], { encoding: "utf8" });
      return result.status === 0 ? result.stdout.trim().split("\n") : null;
    });
    cdp = new Cdp(`ws://127.0.0.1:${portData[0]}${portData[1]}`);
    await cdp.open();
    const setup = await retry("setup target", async () => (await cdp.send("Target.getTargets")).targetInfos.find(target => target.url.endsWith("/setup.html")));
    const attached = await cdp.send("Target.attachToTarget", { targetId: setup.targetId, flatten: true });
    const setupStatus = await retry("setup authorization", async () => {
      const setupResult = await cdp.send("Runtime.evaluate", {
        expression: "(()=>{const button=document.querySelector('#connect');const status=document.querySelector('#status')?.textContent;if(!button)return null;if(status==='Not connected.')button.click();return document.querySelector('#status')?.textContent})()",
        returnByValue: true
      }, attached.sessionId);
      return setupResult.result.value && setupResult.result.value !== "Not connected." ? setupResult.result.value : null;
    });
    stage("setup-status=" + setupStatus);
    await retry("native bridge", async () => (await (await fetch("http://127.0.0.1:" + bridgePort + "/health")).json()).extensionConnected);
    stage("native-ready");
    const results = [];
    stage("rpc-open-facebook");
    results.push(await rpc(bridgePort, "open_facebook", undefined, 1));
    stage("open-facebook-result=" + JSON.stringify(results[0]));
    assert.equal(results[0].error, undefined, "open_facebook failed before fixture read: " + JSON.stringify(results[0]));
    stage("rpc-read-feed");
    results.push(await rpc(bridgePort, "read_feed", undefined, 2));
    stage("rpc-open-messenger");
    results.push(await rpc(bridgePort, "open_messenger", undefined, 3));
    results.push(await rpc(bridgePort, "list_chats", undefined, 4));
    results.push(await rpc(bridgePort, "list_contacts", undefined, 5));
    results.push(await rpc(bridgePort, "open_chat", { chat_id: "1001" }, 6));
    results.push(await rpc(bridgePort, "read_chat", { chat_id: "1001" }, 7));
    stage("rpc-complete");
    for (const result of results) assert.equal(result.error, undefined, JSON.stringify(result));
    assert.equal(results[1].result.posts[0].text, "Deterministic fixture post");
    assert.equal(results[3].result.chats[0].id, "1001");
    assert.deepEqual(results[4].result, [{ id: "1001", name: "Alice Fixture" }]);
    assert.equal(results[5].result.chat.id, "1001");
    assert.equal(results[6].result.messages[0].text, "Hello fixture");
    console.log("Fixture origin: http://127.0.0.1:" + fixturePort);
    console.log("Real Chrome auto-open/content-script fixture smoke passed (not a live Facebook account test)");
  } catch (error) {
    fs.writeSync(2, chromeStderr + "\n");
    throw error;
  } finally {
    cdp?.close();
    if (chrome?.pid) {
      try { process.kill(-chrome.pid, "SIGTERM"); } catch (_) {}
      await Promise.race([new Promise(resolve => chrome.once("exit", resolve)), new Promise(resolve => setTimeout(resolve, 3000))]);
      if (chrome.exitCode === null) try { process.kill(-chrome.pid, "SIGKILL"); } catch (_) {}
    }
    if (bridge) await Promise.race([
      new Promise(resolve => bridge.close(resolve)),
      new Promise(resolve => setTimeout(resolve, 1000))
    ]);
    await new Promise(resolve => fixtures.close(resolve));
    sudo(["rm", "-rf", temporaryRoot]);
  }
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
