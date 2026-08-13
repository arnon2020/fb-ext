# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The repository currently has no Git tags; `extension/manifest.json` and `package.json` both identify the published code line as `0.1.0`.

## [Unreleased]

### Added

- Facebook Groups RPCs: `list_groups`, `read_group_feed`, `read_post`, `search_in_group`, and `search_groups`.
- Explicitly confirmed `join_group` action with immediate-join and pending-approval results.
- Explicitly confirmed `create_post` and `comment_post` actions with exact `feed`/`group` target routing, optional validated HTTP(S) links, and fail-closed rendered controls.
- Semantic extraction for group lists, group posts, full post text, media, rendered comments, engagement counts, privacy, and activity metadata.
- Strict validation for Facebook group identifiers, post URLs, search queries, write text, exact post targets, and consequential-action confirmation.

### Changed

- Facebook navigation RPCs now reload their exact destination before extraction so the current content-script version is present after an extension reload.
- Facebook URL normalization now removes indexed tracking parameters such as `__cft__[0]`.

### Fixed

- Unread message counts now come from Messenger's localized chat badge, and `list_chats` marks each rendered conversation with `unread`.
- Messenger conversation extraction now targets current thread-list rows instead of generic sidebar navigation links.
- Messenger message extraction now reads `role=log` article nodes and their localized accessibility metadata.
- Messenger's Lexical composer now receives one native controlled edit, preventing duplicated draft text and send timeouts.
- Group search no longer treats people/profile result cards as posts.
- Post-dialog extraction now selects the requested post instead of unrelated background-feed articles.
- Comment reactions and media are no longer reported as top-level post metadata.

### Removed

- None.

## [0.1.0] - 2026-08-13

### Added

- Manifest V3 extension with a stable manifest key and extension ID.
- Local JSON-RPC bridge on `127.0.0.1:19850` with WebSocket framing, request correlation, timeouts, health reporting, and origin policy.
- Facebook feed extraction through `read_feed`.
- Messenger RPCs: `list_chats`, `list_contacts`, `open_chat`, `read_chat`, and `send_reply`.
- Navigation RPCs `open_facebook` and `open_messenger`, including content-script readiness checks and automatic tab creation when no matching tab exists.
- Linux user-scope native-host installer and uninstall command.
- Static checks, unit tests, bridge-policy tests, deterministic browser fixture smoke tests, and a fail-closed live self-chat smoke runner.

### Changed

- Replaced the extension's direct loopback WebSocket connection with Chrome Native Messaging plus a local native-host relay.
- Messenger results use stable conversation IDs when visible and explicitly describe their rendered-DOM scope.
- `send_reply` reports local UI acknowledgement separately from delivery and always returns `delivery_verified: false`.

### Fixed

- Chrome 147+ Local Network Access blocking of extension-origin WebSocket connections is avoided by the Native Messaging transport.
- Native bridge reconnection, heartbeat handling, managed origin policy, and content-script readiness retries fail closed instead of silently routing requests while disconnected.
- Null or malformed RPC parameters are rejected with JSON-RPC invalid-params errors.

### Removed

- Direct extension-to-loopback WebSocket transport.

[Unreleased]: https://github.com/arnon2020/fb-ext/compare/8fc89ea...agents/fb-ext-fix-lead
[0.1.0]: https://github.com/arnon2020/fb-ext/tree/8fc89ea
