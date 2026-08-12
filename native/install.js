#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const name = "com.fb_control.bridge.json";
if (process.platform !== "linux") throw new Error("This installer currently supports Linux only");
const browser = process.env.FB_CONTROL_BROWSER || "google-chrome";
if (!/^(google-chrome|google-chrome-for-testing|chromium)$/.test(browser)) throw new Error("Unsupported FB_CONTROL_BROWSER");
const configRoot = process.env.CHROME_CONFIG_HOME || process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
const targetDir = path.join(configRoot, browser, "NativeMessagingHosts");
const target = path.join(targetDir, name);
if (process.argv.includes("--uninstall")) {
  fs.rmSync(target, { force: true });
  console.log(`Removed ${target}`);
} else {
  const host = path.resolve(__dirname, "host.js");
  fs.chmodSync(host, 0o755);
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, name)));
  manifest.path = host;
  fs.mkdirSync(targetDir, { recursive: true });
  if (fs.existsSync(target)) {
    const existing = JSON.parse(fs.readFileSync(target));
    if (existing.name !== "com.fb_control.bridge") throw new Error(`Refusing to overwrite ${target}`);
  }
  fs.writeFileSync(target, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Installed ${target}`);
}
