"use strict";

const { verifySelfContact } = require("./live-smoke-config");

async function runSelfChatSequence(rpc, config, nonce) {
  const contacts = await rpc("list_contacts");
  const self = verifySelfContact(contacts, config);
  const opened = await rpc("open_chat", { chat_id: self.id });
  if (opened?.chat?.id !== config.selfChatId || opened.chat.name !== config.selfMarker) {
    throw new Error("Live smoke refused: opened chat did not exactly match configured self identity");
  }
  const sent = await rpc("send_reply", { chat_id: config.selfChatId, text: nonce });
  if (sent?.chat_id !== config.selfChatId || sent.submitted !== true) {
    throw new Error("Live smoke failed: self-chat send was not acknowledged for the exact configured id");
  }
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const read = await rpc("read_chat", { chat_id: config.selfChatId, limit: 100 });
    if (read?.chat_id !== config.selfChatId) throw new Error("Live smoke refused: read_chat switched away from the configured self chat");
    if (read.messages?.some((message) => message.text === nonce)) return { self, opened, sent, read };
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Live smoke failed: exact nonce was not observed in the same self chat");
}

module.exports = { runSelfChatSequence };
