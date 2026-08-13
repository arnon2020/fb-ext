# Architecture

FB Control is a local-only Chrome Manifest V3 extension. It translates JSON-RPC requests from a trusted local process into navigation and rendered-DOM operations in the user's existing Facebook and Messenger sessions.

## System diagram

```text
Originless local WebSocket client
              |
              | JSON-RPC 2.0, ws://127.0.0.1:19850/
              v
      bridge/server.js
              |
              | WebSocket /extension
              | Origin: chrome-extension://bbfgcblmbpkmgpihncnajcpbdnpejpfd
              v
        native/host.js
              |
              | Chrome Native Messaging
              | 4-byte LE length + JSON payload
              v
 extension/background.js (MV3 service worker)
          /                         \
         | chrome.tabs.sendMessage  | chrome.tabs.sendMessage
         v                          v
facebook-content.js         messenger-content.js
         |                          |
         +------ semantic DOM ------+
                    |
                    v
          Facebook / Messenger UI
```

Responses follow the same route in reverse. No component calls Facebook's private APIs or reads browser cookie storage.

## Components

### `bridge/server.js`

- Binds an HTTP/WebSocket server to IPv4 loopback `127.0.0.1`; the default port is `19850`.
- Accepts originless AI clients only on `/` and the extension relay only on `/extension` with the exact derived extension origin.
- Correlates the client's request ID with a bridge-local ID so multiple clients cannot collide.
- Returns `GET /health` with connection and pending-request state.
- Applies a 1 MiB WebSocket payload ceiling, a 30-second request timeout, and a 20-second extension keepalive.
- Returns transport-level JSON-RPC errors when the extension is absent, disconnects, or times out.

### `native/host.js`

- Is launched by Chrome under the registered name `com.fb_control.bridge`.
- Converts Chrome Native Messaging's four-byte little-endian length-prefixed JSON messages to masked WebSocket frames and back.
- Connects only to `127.0.0.1` and presents the exact extension origin during the `/extension` WebSocket upgrade.
- Exits on malformed/oversized traffic, transport failure, stdin closure, or `native_shutdown`.

### `extension/background.js`

- Owns the Native Messaging port and reconnect/heartbeat lifecycle.
- Contains the RPC routing table and validates method-specific parameters before navigation.
- Finds, creates, or updates Facebook/Messenger tabs; waits for page completion and a content-script readiness ping.
- Sends one content-script action per request and converts browser/content failures to JSON-RPC errors.
- Stores only the local `bridgeConsentGranted` setup flag. It does not store Facebook credentials or content.

### `extension/facebook-content.js`

- Reads the visible Facebook feed, joined-group navigation, group/search result cards, post dialogs, media, and rendered comments.
- Prefers semantic roles, ARIA labels, descriptive `data-ad-*` attributes, and stable URL patterns over generated CSS classes.
- Normalizes Facebook permalinks and removes known tracking parameters.
- Implements the confirmed group-join UI action. It clicks only an exact visible Join label after background validation has accepted `confirm: true`.

### `extension/messenger-content.js`

- Extracts visible conversations, stable IDs, contacts, and rendered messages.
- Resolves chat targets by exact ID or an unambiguous exact name and waits for Messenger SPA navigation.
- Fills the visible composer through its native controlled-input setter and submits through the visible Send control or Enter fallback.
- Treats composer clearing or a newly rendered exact message as UI acknowledgement; it never claims delivery.

## Request and response flow

1. A local client opens `ws://127.0.0.1:19850/` without an HTTP `Origin` header.
2. The client sends a JSON-RPC 2.0 object containing `jsonrpc`, `id`, `method`, and optional `params`.
3. The bridge validates the envelope, rejects requests if no extension is connected, replaces the ID with a bridge-local correlation ID, and forwards the request to `/extension`.
4. `native/host.js` receives the WebSocket frame and writes a length-prefixed JSON message to Chrome.
5. The service worker receives the native message, validates parameters, resolves the method route, and prepares the matching Facebook or Messenger tab.
6. The service worker waits for `status: complete` and an `fb_control_ping` response, then calls `chrome.tabs.sendMessage` with the internal action and parameters.
7. The content script reads or interacts with the currently rendered DOM and returns `{result: ...}` or `{error: ...}`.
8. The service worker emits a JSON-RPC response over Native Messaging.
9. The native host converts it to a WebSocket frame. The bridge restores the original client ID and sends the response to the originating client.

The extractors do not scroll through all history automatically. Counts and arrays describe content currently rendered by Facebook or Messenger, subject to each method's limit.

## Why Native Messaging

The original extension transport connected its MV3 service worker directly to a loopback WebSocket. Chrome 147+ can apply Local Network Access checks to extension-origin connections and block that route even though the server is local. Native Messaging is Chrome's supported extension-to-local-process boundary and is not subject to that page/extension LNA path.

The architecture therefore keeps the public client interface unchanged while moving only the extension-facing leg:

```text
before: service worker -- WebSocket --> loopback bridge
now:    service worker -- Native Messaging --> native host -- WebSocket --> loopback bridge
```

## Security model

- The bridge listens only on `127.0.0.1`, never on a LAN interface.
- AI clients must be non-browser/originless WebSocket clients. Browser-origin connections to `/` are rejected.
- `/extension` accepts only the exact extension origin; the native-host manifest also allowlists that origin.
- Host permissions are limited to Facebook, Messenger, and loopback HTTP. Extension permissions are `storage`, `tabs`, and `nativeMessaging`.
- The extension contains no Facebook credentials, tokens, analytics, remote code, `eval`, or external dependencies.
- Requests and extracted content remain on the machine unless the local AI client deliberately sends them elsewhere.
- Any local process can attempt to reach the bridge port. Run it only on a trusted host and stop it when not in use.
- Consequential methods require client policy: `send_reply` needs an exact self-chat gate in automated live tests, and `join_group` requires `params.confirm === true` for the exact target.

## Stable extension ID

`extension/manifest.json` contains a fixed base64-encoded public key. Chrome derives the unpacked extension ID from that key, so the ID remains stable across machines and reloads.

`bridge/server.js` reproduces Chrome's derivation to construct the allowed origin:

1. Base64-decode the manifest key.
2. Compute SHA-256.
3. Keep the first 16 bytes.
4. Split each byte into high and low nibbles.
5. Map nibble values `0..15` to letters `a..p`.

For this key the result is `bbfgcblmbpkmgpihncnajcpbdnpejpfd`, so both the bridge and `native/com.fb_control.bridge.json` allow only:

```text
chrome-extension://bbfgcblmbpkmgpihncnajcpbdnpejpfd/
```
