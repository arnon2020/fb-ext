"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const net = require("node:net");
const test = require("node:test");
const {
  EXPECTED_EXTENSION_ORIGIN,
  createBridge,
  createFrameParser,
  encodeFrame,
  isAllowedPeer,
  jsonError
} = require("../bridge/server");

function encodeClientFrame(payload) {
  const body = Buffer.from(String(payload));
  assert.ok(body.length < 126, "test helper only supports short frames");
  const mask = crypto.randomBytes(4);
  const masked = Buffer.from(body.map((byte, index) => byte ^ mask[index % 4]));
  return Buffer.concat([Buffer.from([0x81, 0x80 | body.length]), mask, masked]);
}

function openWebSocket(port, pathname, origin) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const key = crypto.randomBytes(16).toString("base64");
    let handshake = Buffer.alloc(0);
    let upgraded = false;
    const messages = [];
    const waiters = [];
    const parse = createFrameParser(({ opcode, payload }) => {
      if (opcode !== 1) return;
      const waiter = waiters.shift();
      if (waiter) waiter(payload.toString("utf8"));
      else messages.push(payload.toString("utf8"));
    });

    socket.once("error", reject);
    socket.on("connect", () => {
      const headers = [
        `GET ${pathname} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        `Sec-WebSocket-Key: ${key}`
      ];
      if (origin) headers.push(`Origin: ${origin}`);
      socket.write(`${headers.join("\r\n")}\r\n\r\n`);
    });
    socket.on("data", (chunk) => {
      if (upgraded) return parse(chunk);
      handshake = Buffer.concat([handshake, chunk]);
      const end = handshake.indexOf("\r\n\r\n");
      if (end === -1) return;
      const header = handshake.subarray(0, end).toString("utf8");
      if (!header.startsWith("HTTP/1.1 101")) return reject(new Error(`upgrade failed: ${header}`));
      upgraded = true;
      const remainder = handshake.subarray(end + 4);
      if (remainder.length) parse(remainder);
      resolve({
        close: () => socket.end(),
        nextMessage: () => messages.length ? Promise.resolve(messages.shift()) : new Promise((done) => waiters.push(done)),
        send: (value) => socket.write(encodeClientFrame(value))
      });
    });
  });
}

test("encodes and parses an unmasked text frame", () => {
  const frames = [];
  const parse = createFrameParser((frame) => frames.push(frame));
  parse(encodeFrame('{"ok":true}'));
  assert.equal(frames.length, 1);
  assert.equal(frames[0].opcode, 1);
  assert.equal(frames[0].payload.toString(), '{"ok":true}');
});

test("parses masked client frames split across chunks", () => {
  const text = Buffer.from("hello bridge");
  const mask = Buffer.from([1, 2, 3, 4]);
  const masked = Buffer.from(text.map((byte, index) => byte ^ mask[index % 4]));
  const frame = Buffer.concat([Buffer.from([0x81, 0x80 | text.length]), mask, masked]);
  const frames = [];
  const parse = createFrameParser((parsed) => frames.push(parsed));
  parse(frame.subarray(0, 5));
  assert.equal(frames.length, 0);
  parse(frame.subarray(5));
  assert.equal(frames[0].payload.toString(), "hello bridge");
});

test("JSON-RPC error preserves zero id", () => {
  const body = JSON.parse(jsonError(0, -32600, "Invalid Request"));
  assert.equal(body.id, 0);
  assert.equal(body.error.code, -32600);
});

test("origin policy separates extension from originless local agents", () => {
  assert.equal(isAllowedPeer("/extension", EXPECTED_EXTENSION_ORIGIN), true);
  assert.equal(isAllowedPeer("/consent", EXPECTED_EXTENSION_ORIGIN), true);
  assert.equal(isAllowedPeer("/extension", undefined), false);
  assert.equal(isAllowedPeer("/extension", "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"), false);
  assert.equal(isAllowedPeer("/extension", "https://evil.example"), false);
  assert.equal(isAllowedPeer("/", undefined), true);
  assert.equal(isAllowedPeer("/", "https://evil.example"), false);
  assert.equal(isAllowedPeer("/extension", "chrome-extension-evil://id"), false);
});

test("routes a JSON-RPC command through the extension and back", async (t) => {
  const bridge = createBridge({ port: 0 });
  await new Promise((resolve, reject) => {
    bridge.server.once("error", reject);
    bridge.listen(resolve);
  });
  t.after(() => new Promise((resolve) => bridge.close(resolve)));
  const port = bridge.server.address().port;
  const extension = await openWebSocket(port, "/extension", EXPECTED_EXTENSION_ORIGIN);
  const client = await openWebSocket(port, "/");
  t.after(() => { extension.close(); client.close(); });

  client.send(JSON.stringify({ jsonrpc: "2.0", id: "agent-7", method: "read_feed", params: { limit: 1 } }));
  const routed = JSON.parse(await extension.nextMessage());
  assert.equal(routed.method, "read_feed");
  assert.equal(routed.id, "1");

  extension.send(JSON.stringify({ jsonrpc: "2.0", id: routed.id, result: { count: 1 } }));
  assert.deepEqual(JSON.parse(await client.nextMessage()), {
    jsonrpc: "2.0",
    id: "agent-7",
    result: { count: 1 }
  });
});
