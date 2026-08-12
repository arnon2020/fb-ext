"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "extension/manifest.json"), "utf8"));
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.minimum_chrome_version, "147");
assert.equal(manifest.background.service_worker, "background.js");
assert.ok(manifest.permissions.includes("storage"));
assert.equal(manifest.action.default_popup, "setup.html");
assert.equal(manifest.options_page, "setup.html");
assert.match(manifest.key, /^[A-Za-z0-9+/=]+$/);
assert.ok(manifest.content_scripts.some((entry) => entry.matches.some((match) => match.includes("facebook.com"))));
assert.ok(manifest.content_scripts.some((entry) => entry.matches.some((match) => match.includes("messenger.com"))));

const sourceFiles = [
  "extension/background.js", "extension/setup.js", "extension/facebook-content.js", "extension/messenger-content.js", "bridge/server.js"
];
for (const relative of sourceFiles) {
  const source = fs.readFileSync(path.join(root, relative), "utf8");
  assert.ok(!/\beval\s*\(/.test(source), `${relative} contains eval`);
  assert.ok(!/https?:\/\/(?!127\.0\.0\.1|www\.facebook\.com|facebook\.com|www\.messenger\.com|messenger\.com)/.test(source), `${relative} contains an unexpected remote URL`);
}
console.log("Static checks passed");
