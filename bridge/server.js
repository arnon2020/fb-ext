#!/usr/bin/env node
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const HOST = "127.0.0.1";
const PORT = Number(process.env.FB_CONTROL_PORT || 19850);
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_PAYLOAD = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30000;
const KEEPALIVE_MS = 20000;

function extensionIdFromKey(key) {
  const digest = crypto.createHash("sha256").update(Buffer.from(key, "base64")).digest().subarray(0, 16);
  return [...digest].flatMap((byte) => [byte >> 4, byte & 0x0f])
    .map((nibble) => String.fromCharCode(97 + nibble)).join("");
}

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../extension/manifest.json"), "utf8"));
if (typeof manifest.key !== "string" || !manifest.key) throw new Error("extension/manifest.json must contain a stable public key");
const EXPECTED_EXTENSION_ORIGIN = `chrome-extension://${extensionIdFromKey(manifest.key)}`;

function encodeFrame(payload, opcode = 0x1) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
  let header;
  if (body.length < 126) {
    header = Buffer.from([0x80 | opcode, body.length]);
  } else if (body.length <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(body.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(body.length), 2);
  }
  return Buffer.concat([header, body]);
}

function createFrameParser(onFrame) {
  let pending = Buffer.alloc(0);
  return function parse(chunk) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      const first = pending[0];
      const second = pending[1];
      const masked = Boolean(second & 0x80);
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (pending.length < 4) return;
        length = pending.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (pending.length < 10) return;
        const bigLength = pending.readBigUInt64BE(2);
        if (bigLength > BigInt(MAX_PAYLOAD)) throw new Error("WebSocket payload too large");
        length = Number(bigLength);
        offset = 10;
      }
      if (length > MAX_PAYLOAD) throw new Error("WebSocket payload too large");
      const maskLength = masked ? 4 : 0;
      if (pending.length < offset + maskLength + length) return;
      const mask = masked ? pending.subarray(offset, offset + 4) : null;
      offset += maskLength;
      const payload = Buffer.from(pending.subarray(offset, offset + length));
      if (mask) for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index % 4];
      pending = pending.subarray(offset + length);
      onFrame({ fin: Boolean(first & 0x80), opcode: first & 0x0f, payload });
    }
  };
}

function jsonError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return JSON.stringify({ jsonrpc: "2.0", id: id ?? null, error });
}

function isAllowedPeer(url, origin) {
  if (url === "/extension" || url === "/consent") return origin === EXPECTED_EXTENSION_ORIGIN;
  return (url === "/" || url === "") && origin === undefined;
}

function attachWebSocket(socket, initialData, handlers) {
  let closed = false;
  const send = (value) => {
    if (!closed && socket.writable) socket.write(encodeFrame(value));
  };
  const close = () => {
    if (closed) return;
    closed = true;
    if (socket.writable) socket.end(encodeFrame(Buffer.alloc(0), 0x8));
  };
  const parse = createFrameParser(({ fin, opcode, payload }) => {
    if (!fin) return close();
    if (opcode === 0x8) return close();
    if (opcode === 0x9) return socket.write(encodeFrame(payload, 0xA));
    if (opcode !== 0x1) return;
    handlers.message(payload.toString("utf8"), { send, close });
  });
  socket.on("data", (chunk) => {
    try { parse(chunk); } catch (_error) { close(); }
  });
  socket.on("close", () => {
    closed = true;
    handlers.close?.();
  });
  socket.on("error", () => close());
  if (initialData?.length) parse(initialData);
  return { send, close };
}

function createBridge({ host = HOST, port = PORT } = {}) {
  let extension = null;
  let extensionKeepalive = null;
  let nextBridgeId = 1;
  const pending = new Map();
  const clients = new Set();

  const server = http.createServer((request, response) => {
    if (request.url === "/health") {
      response.writeHead(extension ? 200 : 503, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: Boolean(extension), extensionConnected: Boolean(extension), pending: pending.size }));
      return;
    }
    response.writeHead(426, { "content-type": "text/plain" });
    response.end("WebSocket upgrade required\n");
  });

  server.on("upgrade", (request, socket, head) => {
    const key = request.headers["sec-websocket-key"];
    const upgrade = String(request.headers.upgrade || "").toLowerCase();
    if (!key || upgrade !== "websocket") return socket.destroy();
    if (!isAllowedPeer(request.url, request.headers.origin)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
    socket.write([
      "HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`, "\r\n"
    ].join("\r\n"));

    if (request.url === "/consent") {
      attachWebSocket(socket, head, { message() {} });
      return;
    }

    const isExtension = request.url === "/extension";
    let peer;
    if (isExtension) {
      extension?.close();
      peer = attachWebSocket(socket, head, {
        message(raw) {
          let response;
          try { response = JSON.parse(raw); } catch (_error) { return; }
          const route = pending.get(String(response.id));
          if (!route) return;
          pending.delete(String(response.id));
          clearTimeout(route.timer);
          response.id = route.originalId;
          route.client.send(JSON.stringify(response));
        },
        close() {
          if (extension !== peer) return;
          extension = null;
          clearInterval(extensionKeepalive);
          extensionKeepalive = null;
          for (const [bridgeId, route] of pending) {
            clearTimeout(route.timer);
            route.client.send(jsonError(route.originalId, -32000, "Browser extension disconnected"));
            pending.delete(bridgeId);
          }
        }
      });
      extension = peer;
      extensionKeepalive = setInterval(() => {
        extension?.send(JSON.stringify({ jsonrpc: "2.0", method: "bridge_ping" }));
      }, KEEPALIVE_MS);
      extensionKeepalive.unref();
      return;
    }

    peer = attachWebSocket(socket, head, {
      message(raw) {
        let requestBody;
        try { requestBody = JSON.parse(raw); } catch (_error) {
          peer.send(jsonError(null, -32700, "Parse error"));
          return;
        }
        if (!requestBody || requestBody.jsonrpc !== "2.0" || requestBody.id === undefined || typeof requestBody.method !== "string") {
          peer.send(jsonError(requestBody?.id, -32600, "Invalid Request"));
          return;
        }
        if (!extension) {
          peer.send(jsonError(requestBody.id, -32000, "Browser extension is not connected"));
          return;
        }
        const bridgeId = String(nextBridgeId++);
        const timer = setTimeout(() => {
          const route = pending.get(bridgeId);
          if (!route) return;
          pending.delete(bridgeId);
          route.client.send(jsonError(route.originalId, -32003, "Browser request timed out"));
        }, REQUEST_TIMEOUT_MS);
        timer.unref();
        pending.set(bridgeId, { client: peer, originalId: requestBody.id, timer });
        extension.send(JSON.stringify({ ...requestBody, id: bridgeId }));
      },
      close() {
        clients.delete(peer);
        for (const [bridgeId, route] of pending) {
          if (route.client !== peer) continue;
          clearTimeout(route.timer);
          pending.delete(bridgeId);
        }
      }
    });
    clients.add(peer);
  });

  function listen(callback) {
    return server.listen(port, host, callback);
  }

  function close(callback) {
    clearInterval(extensionKeepalive);
    extension?.close();
    for (const client of clients) client.close();
    return server.close(callback);
  }

  return { server, listen, close };
}

if (require.main === module) {
  const bridge = createBridge();
  bridge.listen(() => console.log(`FB Control bridge listening on ws://${HOST}:${PORT}`));
  const shutdown = () => bridge.close(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

module.exports = {
  EXPECTED_EXTENSION_ORIGIN,
  createBridge,
  createFrameParser,
  encodeFrame,
  extensionIdFromKey,
  isAllowedPeer,
  jsonError
};
