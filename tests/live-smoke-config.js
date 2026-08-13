"use strict";

const fs = require("node:fs");

function requireLiveSmokeConfig(env = process.env) {
  const required = ["FB_SMOKE_PROFILE_DIR", "FB_SELF_CHAT_ID", "FB_SELF_CHAT_MARKER"];
  const missing = required.filter((name) => !env[name]?.trim());
  if (missing.length) throw new Error(`Live smoke refused before browser launch; missing ${missing.join(", ")}`);
  if (!fs.existsSync(env.FB_SMOKE_PROFILE_DIR)) throw new Error("Live smoke profile directory does not exist");
  if (env.FB_SELF_CHAT_ID.trim() === env.FB_NON_SELF_CHAT_ID?.trim()) {
    throw new Error("Live smoke refused: configured self chat matches a known non-self chat");
  }
  return {
    profileDir: env.FB_SMOKE_PROFILE_DIR,
    selfChatId: env.FB_SELF_CHAT_ID.trim(),
    selfMarker: env.FB_SELF_CHAT_MARKER.trim()
  };
}

function verifySelfContact(contacts, config) {
  const matches = contacts.filter((contact) => contact.id === config.selfChatId && contact.name === config.selfMarker);
  if (matches.length !== 1) throw new Error("Live smoke refused: exact self-chat id/name marker was not uniquely visible");
  return matches[0];
}

module.exports = { requireLiveSmokeConfig, verifySelfContact };
