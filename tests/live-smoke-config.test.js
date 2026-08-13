"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { requireLiveSmokeConfig, verifySelfContact } = require("./live-smoke-config");
const { runSelfChatSequence } = require("./live-smoke-runner");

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

test("live sequence sends only after exact contact and opened-chat gates", async () => {
  const calls = [];
  const config = { selfChatId: "self-1", selfMarker: "Message yourself" };
  const rpc = async (method, params) => {
    calls.push({ method, params });
    if (method === "list_contacts") return [{ id: "self-1", name: "Message yourself" }];
    if (method === "open_chat") return { success: true, chat: { id: "self-1", name: "Message yourself" } };
    if (method === "send_reply") return { submitted: true, chat_id: "self-1" };
    return { chat_id: "self-1", messages: [{ text: "nonce-1" }] };
  };
  await runSelfChatSequence(rpc, config, "nonce-1");
  assert.deepEqual(calls.map(({ method }) => method), ["list_contacts", "open_chat", "send_reply", "read_chat"]);
  assert.equal(calls[2].params.chat_id, "self-1");
});

for (const scenario of [
  { name: "missing self contact", contacts: [] },
  { name: "wrong marker", contacts: [{ id: "self-1", name: "Alice" }] },
  { name: "ambiguous identity", contacts: [{ id: "self-1", name: "Me" }, { id: "self-1", name: "Me" }] }
]) {
  test(`live sequence performs zero sends for ${scenario.name}`, async () => {
    const calls = [];
    await assert.rejects(runSelfChatSequence(async (method) => {
      calls.push(method);
      return scenario.contacts;
    }, { selfChatId: "self-1", selfMarker: scenario.name === "ambiguous identity" ? "Me" : "Message yourself" }, "nonce"), /refused/);
    assert.equal(calls.includes("send_reply"), false);
  });
}

test("live sequence performs zero sends when opened chat identity differs", async () => {
  const calls = [];
  await assert.rejects(runSelfChatSequence(async (method) => {
    calls.push(method);
    if (method === "list_contacts") return [{ id: "self-1", name: "Message yourself" }];
    return { chat: { id: "other", name: "Alice" } };
  }, { selfChatId: "self-1", selfMarker: "Message yourself" }, "nonce"), /opened chat/);
  assert.equal(calls.includes("send_reply"), false);
});
