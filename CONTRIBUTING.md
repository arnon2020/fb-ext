# Contributing

Thanks for improving FB Control. Changes should preserve its local-only transport, rendered-DOM scope, and fail-closed handling of consequential actions.

## Repository layout

```text
extension/
  manifest.json          MV3 permissions, stable key, content-script registration
  background.js          Native Messaging lifecycle, RPC routing, validation, tabs
  facebook-content.js    Facebook feed and Groups DOM operations
  messenger-content.js   Messenger chat DOM operations
  setup.html / setup.js  Explicit local bridge-consent UI
bridge/
  server.js              Loopback HTTP/WebSocket bridge and origin policy
native/
  host.js                Native Messaging <-> WebSocket relay
  install.js             Linux user-scope host installer
  com.fb_control.bridge.json
tests/
  *.test.js              Unit and routing tests
  fixtures/              Sanitized deterministic DOM fixtures
  smoke-*.js             Native, policy, browser-fixture, and live smoke tests
docs/                     Setup, RPC, and error-code reference
```

## Development requirements

- Node.js 18 or newer
- Linux and Chrome 147+ for native/live browser tests
- No runtime npm dependencies

Run the full required gate before committing:

```bash
npm run check
```

This runs static validation and all Node tests. To run tests without the separate static script:

```bash
npm test
```

Additional smoke tests:

```bash
npm run smoke:native
npm run smoke:policy
npm run smoke:auto-open
```

`smoke:auto-open` uses deterministic local Facebook/Messenger-shaped fixtures. It does not prove compatibility with the current Facebook DOM.

The live test is intentionally harder to invoke:

```bash
FB_SMOKE_PROFILE_DIR=/path/to/dedicated-test-profile \
FB_SELF_CHAT_ID=exact-self-chat-id \
FB_SELF_CHAT_MARKER='Message yourself' \
npm run smoke:live
```

Never point it at a regular Chrome profile. Never weaken the exact self-chat identity checks.

## Adding an RPC method

1. **Classify safety first.** Decide whether the method is read-only, navigation-only, or consequential. Consequential methods require an explicit client-side confirmation design and method-specific fail-closed validation.
2. **Add a route in `extension/background.js`.** Define Facebook/Messenger URL patterns, the destination or URL builder, the internal action name, and whether exact navigation is required.
3. **Validate parameters before tab preparation.** Reject missing, conflicting, malformed, off-domain, or unconfirmed inputs with `-32602`. Never navigate to arbitrary caller-provided origins.
4. **Implement the content action.** Put Facebook actions in `facebook-content.js` and Messenger actions in `messenger-content.js`. Prefer roles, ARIA labels, descriptive data attributes, and stable URL patterns. Do not depend primarily on generated CSS classes.
5. **Return a stable result envelope.** Use explicit empty strings, `null`, zeroes, or empty arrays for unavailable rendered fields; do not guess. Consequential results must distinguish UI acknowledgement from delivery or server-side completion.
6. **Add specific content error handling.** Asynchronous handlers must return `true` from the Chrome message listener and call `sendResponse` on success or failure.
7. **Add unit tests.** Cover routing, URL construction, invalid params, extraction, de-duplication, limits, hidden/nested DOM, and consequential refusal paths. Keep fixtures synthetic and free of real account data.
8. **Update documentation.** Add the method to `docs/RPC_API.md`, document new error codes, and update `CHANGELOG.md`.
9. **Run verification.** Execute `npm run check`, the relevant deterministic smoke test, and—when authorized—a conservative live smoke test in an existing prepared Chrome session.

## Code style and conventions

- Use strict-mode, dependency-free CommonJS/JavaScript compatible with the declared Node and Chrome versions.
- Use two-space indentation, semicolons, double quotes, and trailing commas only where already idiomatic.
- Keep service-worker routes declarative and DOM logic inside content scripts.
- Keep transport modules unaware of Facebook/Messenger business semantics.
- Normalize whitespace at extraction boundaries.
- Cap scans and caller limits to avoid unbounded DOM or memory work.
- De-duplicate by stable IDs/permalinks first and deterministic visible fingerprints only as fallback.
- Treat visible/rendered DOM as the scope of truth; never imply that empty results mean no server-side data exists.
- Do not add credential access, cookie extraction, remote code, analytics, or non-loopback transport.
- Preserve the stable manifest key unless intentionally coordinating an extension-ID migration across the manifest, bridge policy, native-host allowlist, tests, and documentation.

## Git workflow

1. Start from an up-to-date default branch.
2. Create one branch per feature or fix, for example:

   ```bash
   git switch -c agent/group-member-counts
   ```

3. Keep commits focused and use imperative Conventional Commit-style subjects such as `feat: add group search RPC` or `fix: exclude nested comment media`.
4. Run `npm run check` before push.
5. Push the branch and open a pull request describing behavior, safety impact, validation, and any live-DOM limitations.

Do not mix generated profile data, credentials, browser state, or unrelated worktree changes into a commit.
