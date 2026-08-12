"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const messenger = require("../extension/messenger-content");
const { conversationFixture, messagesFixture, composerFixture, selectionFixture } = require("./fixtures/messenger");

test("extracts and de-duplicates the visible conversation list", () => {
  assert.deepEqual(messenger.extractChats(conversationFixture()), [
    { id: "1001", name: "Alice", preview: "See you tomorrow", href: "https://www.messenger.com/t/1001" },
    { id: "group:42", name: "Bob's group", preview: "Bob", href: "https://www.messenger.com/t/group%3A42" }
  ]);
});

test("extracts messages from the message container without leaking main-page text", () => {
  assert.deepEqual(messenger.extractMessages(messagesFixture()), [{
    id: "m-1", sender: "Alice", text: "Hello", timestamp: "2026-08-12T10:00:00Z", ariaLabel: "Alice: Hello"
  }]);
});

test("uses the native controlled-input setter and input event sequence", () => {
  const { composer } = composerFixture();
  messenger.setComposerText(composer, "Hello from fixture");
  assert.equal(composer.nativeSetterUsed, true);
  assert.equal(composer.value, "Hello from fixture");
  assert.deepEqual(composer.events, ["beforeinput", "input", "change"]);
});

test("waits for Messenger SPA chat selection to finish", async () => {
  const { doc, location } = selectionFixture();
  await messenger.selectChat("1001", { document: doc, location });
  assert.equal(location.href, "https://www.messenger.com/t/1001");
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
