# FB Control Chrome Extension

A local-only Chrome Extension (Manifest V3) that exposes visible Facebook feed and Messenger actions to an AI agent through JSON-RPC over WebSocket.

## Documentation

- [Setup guide](docs/SETUP.md)
- [JSON-RPC API reference](docs/RPC_API.md)
- [Error codes](docs/ERROR_CODES.md)
- [Architecture](ARCHITECTURE.md)
- [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)
- [Progress tracker](PROGRESS.md)

## Implemented RPC Methods (14)

### Feed & Navigation
- `read_feed` — read visible Facebook feed posts
- `open_facebook` / `open_messenger` — navigate to Facebook/Messenger

### Messenger
- `list_chats` — list visible Messenger conversations
- `read_chat` — read messages in a conversation
- `send_reply` — send a chat message (consequential)
- `open_chat` — open a specific chat
- `list_contacts` — list Messenger contacts

### Groups
- `list_groups` — list groups the user has joined
- `read_group_feed` — read posts in a group
- `read_post` — read full post + comments
- `search_in_group` — search posts within a group
- `search_groups` — search public groups
- `join_group` — join a public group (consequential)

The extension does not contain credentials, call Facebook APIs, load remote code, track activity, or send data anywhere except the loopback bridge. It operates on pages where the Chrome user is already signed in.

## Quick Start

This minimal loop is intended for an AI agent running on the same machine as Chrome.

### Prerequisites

- Chrome is open and signed in to Facebook.
- The unpacked extension is loaded through `chrome://extensions` → **Load unpacked**.
- The bridge server is running with `npm start` and listening on `127.0.0.1:19850`.

### Connect

Install the Python WebSocket client with `python3 -m pip install websockets`, then connect to the loopback bridge:

```python
import asyncio
import json

import websockets


async def main():
    async with websockets.connect("ws://127.0.0.1:19850/") as ws:
        # 1. Check unread activity.
        await ws.send(json.dumps({
            "jsonrpc": "2.0", "id": 1,
            "method": "get_unread_counts", "params": {}
        }))
        counts = json.loads(await ws.recv())

        # 2. Read chats currently marked unread in rendered Messenger DOM.
        if counts["result"]["messages"] > 0:
            await ws.send(json.dumps({
                "jsonrpc": "2.0", "id": 2,
                "method": "list_chats", "params": {"limit": 30}
            }))
            chats = json.loads(await ws.recv())
            request_id = 3
            for chat in chats["result"]["chats"]:
                if chat.get("unread"):
                    await ws.send(json.dumps({
                        "jsonrpc": "2.0", "id": request_id,
                        "method": "read_chat",
                        "params": {"chat_id": chat["id"], "limit": 10}
                    }))
                    messages = json.loads(await ws.recv())
                    request_id += 1
                    # Process messages and, after validating the exact target,
                    # optionally issue a separate send_reply request.
                    print(chat["name"], messages["result"]["messages"])


asyncio.run(main())
```

### Node.js Example

Install `ws` in the client project with `npm install ws`:

```javascript
const WebSocket = require("ws");
const ws = new WebSocket("ws://127.0.0.1:19850/");

ws.on("open", () => {
  ws.send(JSON.stringify({
    jsonrpc: "2.0", id: 1,
    method: "read_feed", params: { limit: 10 }
  }));
});

ws.on("message", (data) => {
  const response = JSON.parse(data);
  console.log(response);
});
```

### Common Workflows

- **Poll for new activity:** call `get_unread_counts` every 5–10 minutes.
- **Read and reply to messages:** `list_chats` → `read_chat` → `send_reply`.
- **Monitor groups:** `list_groups` → `read_group_feed`.
- **Check notifications:** call `read_notifications`.

### Consequential Actions

Methods that write to Facebook must be authorized and validated by the calling agent for the exact target before execution. `create_post`, `comment_post`, `react_post`, and `join_group` additionally require `confirm: true`. `send_reply` does not accept that parameter; clients must instead verify the exact `chat_id` (and should verify its visible name) before calling it. Automated sending should be restricted to a uniquely verified self-chat unless the user explicitly authorizes another recipient.

## Architecture

Chrome MV3 service workers cannot listen on TCP ports. A small dependency-free Node.js bridge listens on `127.0.0.1:19850`. The service worker talks to the registered native host through Chrome Native Messaging; that host connects to the bridge's extension endpoint. AI agents connect to `/` and send JSON-RPC requests.

```text
AI client -> loopback bridge -> native host -> MV3 service worker -> content script -> page DOM
```

## Requirements and installation

1. Install Node.js 18 or newer.
2. Install the Native Messaging host and start the local bridge:

   ```bash
   npm run native:install
   npm start
   ```

3. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the `extension/` directory.
4. Chrome opens the **FB Control setup** page. Click **Connect**. If the page is closed, click the extension toolbar icon or its **Extension options** link to reopen it.
5. Open and sign in to `https://www.facebook.com/` and/or `https://www.messenger.com/` in normal tabs.
6. If those pages were already open when the extension was installed or reloaded, refresh them once so the content scripts are injected.

Chrome 147+ can block extension-origin WebSockets to loopback behind Local Network Access. The extension therefore uses Chrome Native Messaging to reach a narrowly registered local host, which forwards messages to the loopback bridge. The host manifest allows only this extension's stable ID. The service worker reconnects if the host or bridge restarts. `GET http://127.0.0.1:19850/health` returns HTTP 200 when connected and 503 otherwise.

The installer currently supports Linux user-scope Chrome. For Chrome for Testing use `FB_CONTROL_BROWSER=google-chrome-for-testing npm run native:install`. Remove the registration with `npm run native:uninstall` (using the same environment variable when applicable).

The installed host and bridge default to port 19850. Custom ports are intended for controlled tests where both Chrome (and therefore its native-host child) and the bridge inherit the same `FB_CONTROL_PORT` value.

## JSON-RPC API

Connect a WebSocket client to `ws://127.0.0.1:19850/`. Every command must be a JSON-RPC 2.0 request with an `id`. Results describe the currently rendered DOM; pagination and hidden/off-screen history are not fetched.

Methods that need Facebook or Messenger reuse a matching tab when possible. If none exists, the extension opens the appropriate site, waits for the tab to finish loading and for its content script to become ready, then performs the requested action.

### `open_facebook` and `open_messenger`

Open a new tab for the requested site and wait until its content script is ready.

```json
{"jsonrpc":"2.0","id":1,"method":"open_facebook"}
{"jsonrpc":"2.0","id":2,"method":"open_messenger"}
```

The result contains `success: true` and the created tab's `id` and `url`.

### `read_feed`

Reads visible Facebook feed posts. `limit` defaults to 20 and is capped at 100.

Extraction prefers semantic roles/ARIA and Facebook's descriptive rendering attributes over generated CSS classes. Duplicate renderings of the same permalink are collapsed, tracking parameters are removed from returned Facebook permalinks, and dynamically inserted feed items are picked up by a debounced `MutationObserver`. Only the first 500 candidate article nodes are scanned and at most 100 posts are retained per refresh.

```json
{"jsonrpc":"2.0","id":1,"method":"read_feed","params":{"limit":10}}
```

Result fields: `posts[]` with `id`, `author`, `text`, `timestamp`, and `permalink`; plus `count` and `url`.

### Notifications, unread counts, profiles, and reactions

```json
{"jsonrpc":"2.0","id":5,"method":"read_notifications","params":{"limit":20}}
{"jsonrpc":"2.0","id":6,"method":"get_unread_counts"}
{"jsonrpc":"2.0","id":7,"method":"read_profile","params":{"profile_url":"https://www.facebook.com/example.user"}}
{"jsonrpc":"2.0","id":8,"method":"react_post","params":{"post_url":"https://www.facebook.com/example.user/posts/123","type":"like","confirm":true}}
```

`read_notifications` returns visible notification rows with required `type`, `text`, `timestamp`, and normalized Facebook `url` fields. Known types are classified deterministically from rendered text and stable notification URL tokens; unmatched rows use `type: "unknown"`. `get_unread_counts` combines Facebook's rendered notification badge with Messenger's rendered chat unread label (for example, `Chats · 3 unread` or `แชท · 3 ยังไม่ได้อ่าน`). An absent rendered badge is reported as `0`, not inferred from a private API. `read_profile` reads the signed-in user's `/me/` profile by default or one validated HTTPS Facebook profile URL supplied by the caller, returning `name`, `bio`, `work[]`, and `education[]`.

`react_post.params.type` supports `like`, `love`, `haha`, `wow`, `sad`, and `angry`. It is consequential and fails closed unless `confirm` is exactly `true` for the exact validated `post_url` and type. The extension never chooses a feed post automatically. Success returns `{"reacted":true,"type":"..."}`.

### Facebook Groups

The Groups API uses the same Facebook content script and only reads rendered DOM. Navigation methods validate identifiers and URLs before changing the existing Facebook tab.

```json
{"jsonrpc":"2.0","id":10,"method":"list_groups"}
{"jsonrpc":"2.0","id":11,"method":"read_group_feed","params":{"group_id":"123456789","limit":20}}
{"jsonrpc":"2.0","id":12,"method":"read_post","params":{"post_url":"https://www.facebook.com/groups/123456789/posts/987654321/","comment_limit":20}}
{"jsonrpc":"2.0","id":13,"method":"search_in_group","params":{"group_id":"123456789","query":"release notes","limit":20}}
{"jsonrpc":"2.0","id":14,"method":"search_groups","params":{"query":"robotics","limit":20}}
```

`list_groups` returns visible joined groups with `id`, `name`, `member_count`, `url`, and `last_activity`. Fields unavailable in the rendered list, such as a hidden member count, are returned as `null` or an empty string rather than guessed.

Group feed and search posts contain `author`, `text`, `timestamp`, `permalink`, `reactions_count`, and `comments_count`. `read_post` expands a visible “See more” control when present and returns the full rendered post, HTTP(S) media URLs, and currently rendered comments. It does not fetch hidden comment pages or call Facebook APIs.

`search_groups` returns public search cards with `name`, `member_count`, `url`, `description`, `privacy`, and `category`; unavailable optional metadata is empty rather than inferred.

`join_group` is consequential and fails closed unless the local client supplies explicit confirmation together with exactly one validated group selector:

```json
{"jsonrpc":"2.0","id":15,"method":"join_group","params":{"group_id":"123456789","confirm":true}}
```

The result distinguishes an immediate join from a request awaiting approval. Clients must obtain confirmation for the exact target group before setting `confirm: true`; the extension never chooses a search result automatically.

### `create_post`

Creates a post on one explicit target. `target` must be exactly `"feed"` or `"group"`; the group target additionally requires `group_id`. The call is consequential and fails closed unless `text` is non-empty and `confirm` is exactly `true`. An optional `link` must be a valid HTTP(S) URL.

```json
{"jsonrpc":"2.0","id":16,"method":"create_post","params":{"target":"feed","text":"Hello from my feed","link":"https://example.com/resource","confirm":true}}
```

```json
{"jsonrpc":"2.0","id":17,"method":"create_post","params":{"target":"group","group_id":"123456789","text":"Hello group","confirm":true}}
```

The extension selects only the exact rendered create-post and Post controls. Success means Facebook acknowledged the local UI action by closing/clearing the editor or rendering the text; `publication_verified` remains `false` and does not claim server publication or audience visibility.

### `comment_post`

Adds a text comment to one exact validated Facebook `post_url`. It requires non-empty `text` and explicit `confirm: true`.

```json
{"jsonrpc":"2.0","id":18,"method":"comment_post","params":{"post_url":"https://www.facebook.com/example/posts/123456789/","text":"Thanks for sharing","confirm":true}}
```

The editor and exact Comment control must both be visible inside the requested post surface. The extension never falls back to a page-wide editor or keyboard submission. Success reports local UI acknowledgement only and keeps `publication_verified: false`.

### `list_chats`

Reads visible, de-duplicated Messenger conversation rows. `limit` defaults to 30 and is capped at 100.

```json
{"jsonrpc":"2.0","id":2,"method":"list_chats","params":{"limit":30}}
```

Result fields: `chats[]` with `id`, `name`, `preview`, `href`, and boolean `unread`; plus `count` and `url`.

### `list_contacts`

Returns the visible, de-duplicated Messenger contacts as an array containing only stable `id` and `name` fields.

```json
{"jsonrpc":"2.0","id":3,"method":"list_contacts"}
```

### `open_chat`

Selects one visible Messenger conversation. Supply exactly one selector: `chat_id` or an exact `chat_name`. Duplicate visible names are rejected as ambiguous; use `chat_id` in that case.

```json
{"jsonrpc":"2.0","id":4,"method":"open_chat","params":{"chat_id":"123456789"}}
```

The result contains `success: true`, the selected chat's stable `id` and `name`, and the resulting URL.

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
- `-32002`: content script communication failure
- `-32003`: browser request timed out
- `-32011` / `-32012` / `-32013`: chat read/send/open interaction failure

## Security and privacy

- The bridge binds only to IPv4 loopback (`127.0.0.1`), not the LAN.
- The native-host manifest allows only this build's stable extension origin (`chrome-extension://bbfgcblmbpkmgpihncnajcpbdnpejpfd/`). Its bridge WebSocket uses the same exact origin. The AI endpoint accepts only originless non-browser clients.
- There are no API keys, cookies, credential extraction, analytics, tracking, `eval`, remote code, or external dependencies.
- The manifest grants `nativeMessaging`, `tabs`, local `storage` for the setup-completed flag, and host access to Facebook and Messenger.
- Any local process can connect to the loopback port. Run the bridge only on a trusted machine and stop it when unused.
- This tool automates a user session and may be affected by Facebook terms, rate limits, account protections, accessibility labels, and UI changes. Use conservatively.

## Validation

Run static checks, bridge frame-parser and origin-policy tests, the full in-process JSON-RPC routing test, and sanitized offline Facebook DOM fixture tests:

```bash
npm test
npm run check
npm run smoke:native
npm run smoke:auto-open
```

`smoke:auto-open` runs real Chrome against deterministic local Facebook/Messenger-shaped fixtures. It verifies tab orchestration, content-script readiness, feed/chat extraction, contact listing, chat selection, and Native Messaging without using a Facebook account. It does not prove compatibility with the current live Facebook DOM.

### Live account smoke safety

The live smoke is strictly opt-in and requires all of these variables:

```bash
FB_SMOKE_PROFILE_DIR=/path/to/dedicated-test-profile \
FB_SELF_CHAT_ID=exact-self-chat-id \
FB_SELF_CHAT_MARKER='Message yourself' \
npm run smoke:live
```

Use a dedicated disposable test profile only. Never provide or copy your regular Chrome profile.

The live smoke sends one unique nonce message only after it has matched exactly one visible contact with both the configured self-chat ID and exact visible self marker, opened that exact chat, and re-confirmed its returned ID and name. It then reads the same self chat until the exact nonce appears. It never chooses the first contact, guesses a name, or sends to another contact, group, or third party. Missing configuration, an absent or ambiguous self identity, or any chat-identity mismatch causes refusal before sending; missing configuration causes refusal before Chrome launches.

Automated fixture checks cannot prove current Facebook DOM compatibility. Before relying on live automation, use only a dedicated test profile and follow the self-chat-only live smoke gate above.

The offline feed fixture covers author/text/timestamp/permalink extraction, hidden-post filtering, permalink deduplication and normalization, request limits, and dynamic insertion. It deliberately contains no Facebook account data. Because Facebook changes its rendered DOM frequently, a successful offline run is not evidence that the selectors match the current live site; repeat the browser smoke test after Facebook UI changes.
