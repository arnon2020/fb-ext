#!/usr/bin/env node
"use strict";

const { requireLiveSmokeConfig } = require("./live-smoke-config");

// Validate all safety inputs before starting or copying a browser profile.
const config = requireLiveSmokeConfig();
throw new Error(
  `Live account smoke is UNVERIFIED: safe browser automation is not configured for profile ${config.profileDir}. ` +
  "No browser was launched and zero messages were sent. The deterministic smoke is npm run smoke:auto-open."
);
