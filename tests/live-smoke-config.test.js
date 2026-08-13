"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { requireLiveSmokeConfig, verifySelfContact } = require("./live-smoke-config");

test("live smoke refuses before launch when explicit self identity is missing", () => {
  assert.throws(() => requireLiveSmokeConfig({}), /missing FB_SMOKE_PROFILE_DIR, FB_SELF_CHAT_ID, FB_SELF_CHAT_MARKER/);
});

test("live smoke refuses a configured known non-self chat", () => {
  assert.throws(() => requireLiveSmokeConfig({ FB_SMOKE_PROFILE_DIR: __dirname, FB_SELF_CHAT_ID: "1", FB_SELF_CHAT_MARKER: "Me", FB_NON_SELF_CHAT_ID: "1" }), /known non-self/);
});

test("self contact proof requires one exact id and exact visible marker", () => {
  const config = { selfChatId: "self-1", selfMarker: "Message yourself" };
  assert.throws(() => verifySelfContact([], config), /not uniquely visible/);
  assert.throws(() => verifySelfContact([{ id: "self-1", name: "Alice" }], config), /not uniquely visible/);
  assert.throws(() => verifySelfContact([{ id: "self-1", name: "Message yourself" }, { id: "self-1", name: "Message yourself" }], config), /not uniquely visible/);
  assert.deepEqual(verifySelfContact([{ id: "self-1", name: "Message yourself" }], config), { id: "self-1", name: "Message yourself" });
});
