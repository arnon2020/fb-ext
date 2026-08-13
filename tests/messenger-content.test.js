"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const messenger = require("../extension/messenger-content");
const {
  conversationFixture,
  currentMessengerFixture,
  messagesFixture,
  currentMessagesFixture,
  composerFixture,
  lexicalComposerFixture,
  selectionFixture
} = require("./fixtures/messenger");

test("extracts and de-duplicates the visible conversation list", () => {
  assert.deepEqual(messenger.extractChats(conversationFixture()), [
    { id: "1001", name: "Alice", preview: "See you tomorrow", href: "https://www.messenger.com/t/1001", unread: false },
    { id: "group:42", name: "Bob's group", preview: "Bob", href: "https://www.messenger.com/t/group%3A42", unread: false }
  ]);
});

test("list contacts contains only stable id and name fields", () => {
  assert.deepEqual(messenger.contactsFromChats(messenger.extractChats(conversationFixture())), [
    { id: "1001", name: "Alice" },
    { id: "group:42", name: "Bob's group" }
  ]);
});

test("extracts current Messenger thread rows instead of generic navigation links", () => {
  assert.deepEqual(messenger.extractChats(currentMessengerFixture()), [
    {
      id: "9490517984378986",
      name: "Phetcharat Arnon",
      preview: "Latest message",
      href: "https://www.messenger.com/e2ee/t/9490517984378986/",
      unread: false
    },
    { id: "1001", name: "Alice", preview: "See you tomorrow", href: "https://www.messenger.com/t/1001/", unread: true }
  ]);
});

test("reads the Messenger unread badge from localized chat navigation labels", () => {
  const labels = ["แชท · 3 ยังไม่ได้อ่าน", "คำขอ · 8 ยังไม่ได้อ่าน", "Chats, 2 unread"]
    .map((label) => ({ getAttribute() { return label; } }));
  const doc = { querySelectorAll() { return labels; } };
  assert.equal(messenger.unreadMessageCount(doc), 3);
});

test("resolves a visible chat by exact id or case-insensitive exact name", () => {
  const doc = conversationFixture();
  assert.equal(messenger.resolveChat({ chat_id: "1001" }, doc).name, "Alice");
  assert.equal(messenger.resolveChat({ chat_name: "alice" }, doc).id, "1001");
});

test("rejects missing, conflicting, unknown and ambiguous chat selectors", () => {
  assert.throws(() => messenger.resolveChat({}, conversationFixture()), /Exactly one/);
  assert.throws(() => messenger.resolveChat({ chat_id: "1001", chat_name: "Alice" }, conversationFixture()), /Exactly one/);
  assert.throws(() => messenger.resolveChat({ chat_name: "Missing" }, conversationFixture()), /No visible conversation/);
  assert.throws(() => messenger.resolveChat({ chat_name: "Alice" }, conversationFixture({ duplicateName: true })), /Multiple visible conversations/);
});

test("extracts messages from the message container without leaking main-page text", () => {
  assert.deepEqual(messenger.extractMessages(messagesFixture()), [{
    id: "m-1", sender: "Alice", text: "Hello", timestamp: "2026-08-12T10:00:00Z", ariaLabel: "Alice: Hello"
  }]);
});

test("extracts current Messenger articles and Thai accessibility metadata from role=log", () => {
  assert.deepEqual(messenger.extractMessages(currentMessagesFixture()), [{
    id: "mid.current-dom",
    sender: "คุณ",
    text: "Hello from the current DOM",
    timestamp: "11 มีนาคม 2023 20:42",
    ariaLabel: "เมื่อ 11 มีนาคม 2023 20:42, คุณ: Hello from the current DOM"
  }]);
});

test("uses the native controlled-input setter and one input event sequence", () => {
  const { composer } = composerFixture();
  messenger.setComposerText(composer, "Hello from fixture");
  assert.equal(composer.nativeSetterUsed, true);
  assert.equal(composer.value, "Hello from fixture");
  assert.deepEqual(composer.events, ["input", "change"]);
});

test("uses one native Lexical edit without redispatching duplicate input events", () => {
  const { doc, composer, range, selection } = lexicalComposerFixture();
  messenger.setComposerText(composer, "Hello from fixture");
  assert.equal(composer.textContent, "Hello from fixture");
  assert.equal(range.selected, composer);
  assert.equal(selection.removed, true);
  assert.equal(selection.added, range);
  assert.deepEqual(doc.execCommands, [["insertText", "Hello from fixture"]]);
  assert.deepEqual(composer.events, []);
});

test("lets a normal asynchronous Lexical commit win before fallback", async () => {
  const { doc, composer, send } = lexicalComposerFixture({ commitDelay: 50 });
  const started = Date.now();
  const result = await messenger.sendReply(
    { chat_id: "9490517984378986", text: "Delayed fixture" },
    { document: doc, location: { href: "https://www.messenger.com/e2ee/t/9490517984378986" } }
  );
  assert.ok(Date.now() - started >= 40);
  assert.equal(send.clicked, true);
  assert.equal(composer.textContent, "");
  assert.deepEqual(composer.events, []);
  assert.deepEqual(result, {
    submitted: true,
    chat_id: "9490517984378986",
    verification: "composer_cleared",
    delivery_verified: false
  });
});

test("falls back when Chrome reports insertText success without a Lexical commit", async () => {
  const { doc, composer, send } = lexicalComposerFixture({ skipCommit: true });
  const result = await messenger.sendReply(
    { chat_id: "9490517984378986", text: "Fallback fixture" },
    { document: doc, location: { href: "https://www.messenger.com/e2ee/t/9490517984378986" } }
  );
  assert.equal(send.clicked, true);
  assert.deepEqual(composer.events, ["input"]);
  assert.deepEqual(doc.execCommands, [["insertText", "Fallback fixture"]]);
  assert.deepEqual(result, {
    submitted: true,
    chat_id: "9490517984378986",
    verification: "composer_cleared",
    delivery_verified: false
  });
});

test("waits for Messenger SPA chat selection to finish", async () => {
  const { doc, location } = selectionFixture();
  await messenger.selectChat("1001", { document: doc, location });
  assert.equal(location.href, "https://www.messenger.com/t/1001");
});

test("opens a chat by name and returns its stable identity", async () => {
  const { doc, location } = selectionFixture();
  assert.deepEqual(await messenger.openChat({ chat_name: "Alice" }, { document: doc, location }), {
    success: true,
    chat: { id: "1001", name: "Alice" },
    url: "https://www.messenger.com/t/1001"
  });
});

test("verifies the send UI action without claiming delivery", async () => {
  const { doc, send } = composerFixture();
  const result = await messenger.sendReply(
    { chat_id: "1001", text: "Hello" },
    { document: doc, location: { href: "https://www.messenger.com/t/1001" } }
  );
  assert.equal(send.clicked, true);
  assert.deepEqual(result, {
    submitted: true,
    chat_id: "1001",
    verification: "composer_cleared",
    delivery_verified: false
  });
});
