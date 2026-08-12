# FB Control Chrome Extension

A local-only Chrome Extension (Manifest V3) that exposes visible Facebook feed and Messenger actions to an AI agent through JSON-RPC over WebSocket.

The extension does not contain credentials, call Facebook APIs, load remote code, track activity, or send data anywhere except the loopback bridge. It operates on pages where the Chrome user is already signed in.

## Architecture

Chrome MV3 service workers cannot listen on TCP ports. A small dependency-free Node.js bridge therefore listens on `127.0.0.1:19850`. The extension service worker connects to `/extension` as a WebSocket client; AI agents connect to `/` and send JSON-RPC requests. The bridge correlates responses without inspecting or storing page data.

```text
AI client -> ws://127.0.0.1:19850 -> MV3 service worker -> content script -> page DOM
```

## Requirements and installation

1. Install Node.js 18 or newer.
2. Start the local bridge from this repository:

   ```bash
   npm start
   ```

3. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the `extension/` directory.
4. Chrome opens the **FB Control setup** page. Click **Allow and connect**, then approve Chrome's Local Network Access prompt. If the page is closed, click the extension toolbar icon or its **Extension options** link to reopen it.
5. Open and sign in to `https://www.facebook.com/` and/or `https://www.messenger.com/` in normal tabs.
6. If those pages were already open when the extension was installed or reloaded, refresh them once so the content scripts are injected.

Chrome 147+ applies Local Network Access (LNA) permission checks to loopback WebSockets. A service worker cannot display that permission prompt itself, so the setup page first makes a user-initiated probe from a visible extension document. Once approved, the extension stores only that completed-setup flag locally; this lets an evicted MV3 worker reconnect when Chrome wakes it again. The service worker also reconnects if the bridge restarts and sends a 20-second heartbeat. `GET http://127.0.0.1:19850/health` returns HTTP 200 when the extension is connected and 503 otherwise.

If Chrome previously denied access, open `chrome://settings/content/localNetworkAccess`, remove the blocked entry for **FB Control**, then repeat step 4. Do not disable LNA globally.

To use another port, start with `FB_CONTROL_PORT=19851 npm start` and change `BRIDGE_URL` in `extension/background.js` to the same port before reloading the extension.

## JSON-RPC API

Connect a WebSocket client to `ws://127.0.0.1:19850/`. Every command must be a JSON-RPC 2.0 request with an `id`. Results describe the currently rendered DOM; pagination and hidden/off-screen history are not fetched.

### `read_feed`

Reads visible Facebook feed posts. `limit` defaults to 20 and is capped at 100.

Extraction prefers semantic roles/ARIA and Facebook's descriptive rendering attributes over generated CSS classes. Duplicate renderings of the same permalink are collapsed, tracking parameters are removed from returned Facebook permalinks, and dynamically inserted feed items are picked up by a debounced `MutationObserver`. Only the first 500 candidate article nodes are scanned and at most 100 posts are retained per refresh.

```json
{"jsonrpc":"2.0","id":1,"method":"read_feed","params":{"limit":10}}
```

Result fields: `posts[]` with `id`, `author`, `text`, `timestamp`, and `permalink`; plus `count` and `url`.

### `list_chats`

Reads visible, de-duplicated Messenger conversation rows. `limit` defaults to 30 and is capped at 100.

```json
{"jsonrpc":"2.0","id":2,"method":"list_chats","params":{"limit":30}}
```

Result fields: `chats[]` with `id`, `name`, `preview`, and `href`; plus `count` and `url`.

### `read_chat`

Reads only messages currently rendered inside Messenger's message container. If `chat_id` differs from the open conversation, it must be visible in the conversation list; the call waits for the SPA URL and conversation surface to change before extracting messages. `limit` defaults to 50 and is capped at 200.

```json
{"jsonrpc":"2.0","id":3,"method":"read_chat","params":{"chat_id":"123456789","limit":50}}
```

### `send_reply`

Selects an optional visible `chat_id`, fills the Messenger composer through its native controlled-input setter and events, and activates the visible Send control (or Enter fallback).

```json
{"jsonrpc":"2.0","id":4,"method":"send_reply","params":{"chat_id":"123456789","text":"Hello"}}
```

The method rejects empty text and reports an explicit error when the conversation or composer cannot be found, the composer does not accept the text, or Messenger does not acknowledge the submit action. A successful result uses `submitted: true`, reports whether verification came from `composer_cleared` or `message_rendered`, and always sets `delivery_verified: false`. This verifies only local UI acknowledgement; it does not claim server delivery, recipient receipt, or read status. Sending is a consequential action: clients should require user confirmation before calling it.

## Errors

Standard JSON-RPC errors are used where applicable:

- `-32700`: invalid JSON
- `-32600`: invalid JSON-RPC request
- `-32601`: unknown method
- `-32000`: browser extension disconnected
- `-32001`: no matching Facebook/Messenger tab
- `-32002`: content script communication failure
- `-32003`: browser request timed out
- `-32011` / `-32012`: chat read/send page interaction failure

## Security and privacy

- The bridge binds only to IPv4 loopback (`127.0.0.1`), not the LAN.
- WebSocket upgrade origins are fail-closed: `/extension` and the one-shot `/consent` probe accept only this build's stable, public-key-derived extension origin (`chrome-extension://bbfgcblmbpkmgpihncnajcpbdnpejpfd`). The AI endpoint accepts only originless non-browser clients. Other extensions and ordinary web pages receive HTTP 403.
- There are no API keys, cookies, credential extraction, analytics, tracking, `eval`, remote code, or external dependencies.
- The manifest grants `tabs`, local `storage` for the consent-completed flag, and host access to Facebook, Messenger, and the explicit loopback bridge origin.
- Any local process can connect to the loopback port. Run the bridge only on a trusted machine and stop it when unused.
- This tool automates a user session and may be affected by Facebook terms, rate limits, account protections, accessibility labels, and UI changes. Use conservatively.

## Validation

Run static checks, bridge frame-parser and origin-policy tests, the full in-process JSON-RPC routing test, and sanitized offline Facebook DOM fixture tests:

```bash
npm test
npm run check
```

Automated checks cannot prove current Facebook DOM compatibility. Before relying on it, perform a browser smoke test: load the unpacked extension with no errors, refresh both sites, call all four methods, compare extracted content to the visible UI, and send a harmless message to a test conversation you control.

The offline feed fixture covers author/text/timestamp/permalink extraction, hidden-post filtering, permalink deduplication and normalization, request limits, and dynamic insertion. It deliberately contains no Facebook account data. Because Facebook changes its rendered DOM frequently, a successful offline run is not evidence that the selectors match the current live site; repeat the browser smoke test after Facebook UI changes.
