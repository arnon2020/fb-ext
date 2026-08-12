#!/usr/bin/env node
"use strict";

const crypto = require("node:crypto");
const net = require("node:net");
const { EXPECTED_EXTENSION_ORIGIN, createFrameParser } = require("../bridge/server");

const port = Number(process.env.FB_CONTROL_PORT || 19850);
const MAX_NATIVE_MESSAGE = 64 * 1024 * 1024;
let input = Buffer.alloc(0);
let socket;
let upgraded = false;
let handshake = Buffer.alloc(0);

function writeNative(message) {
  const body = Buffer.from(JSON.stringify(message));
  if (body.length > 1024 * 1024) process.exit(1);
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([header, body]));
}

function writeWebSocket(message) {
  if (!upgraded) return;
  const body = Buffer.from(JSON.stringify(message));
  if (body.length > 1024 * 1024) process.exit(1);
  const mask = crypto.randomBytes(4);
  let header;
  if (body.length < 126) header = Buffer.from([0x81, 0x80 | body.length]);
  else if (body.length <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x81; header[1] = 0xfe; header.writeUInt16BE(body.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81; header[1] = 0xff; header.writeBigUInt64BE(BigInt(body.length), 2);
  }
  const masked = Buffer.from(body.map((byte, index) => byte ^ mask[index % 4]));
  socket.write(Buffer.concat([header, mask, masked]));
}

process.stdin.on("data", (chunk) => {
  input = Buffer.concat([input, chunk]);
  while (input.length >= 4) {
    const length = input.readUInt32LE(0);
    if (length > MAX_NATIVE_MESSAGE) process.exit(1);
    if (input.length < length + 4) return;
    const message = JSON.parse(input.subarray(4, length + 4));
    input = input.subarray(length + 4);
    if (message?.type === "native_shutdown") return shutdown();
    writeWebSocket(message);
  }
});
function shutdown() { socket?.destroy(); process.exit(0); }
process.stdin.on("end", shutdown);
process.stdin.on("error", shutdown);
process.stdin.on("close", shutdown);

const parseFrames = createFrameParser(({ opcode, payload }) => {
  if (opcode === 1) writeNative(JSON.parse(payload.toString("utf8")));
});

socket = net.createConnection({ host: "127.0.0.1", port }, () => {
  const key = crypto.randomBytes(16).toString("base64");
  socket.write([
    "GET /extension HTTP/1.1", `Host: 127.0.0.1:${port}`, "Connection: Upgrade", "Upgrade: websocket",
    "Sec-WebSocket-Version: 13", `Sec-WebSocket-Key: ${key}`, `Origin: ${EXPECTED_EXTENSION_ORIGIN}`, "", ""
  ].join("\r\n"));
});
socket.on("data", (chunk) => {
  if (upgraded) return parseFrames(chunk);
  handshake = Buffer.concat([handshake, chunk]);
  const end = handshake.indexOf("\r\n\r\n");
  if (end === -1) return;
  if (!handshake.subarray(0, end).toString().startsWith("HTTP/1.1 101")) process.exit(1);
  upgraded = true;
  const remainder = handshake.subarray(end + 4);
  if (remainder.length) parseFrames(remainder);
});
socket.on("error", () => process.exit(1));
socket.on("close", () => process.exit(0));
