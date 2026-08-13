# JSON-RPC API reference

Connect an originless local WebSocket client to:

```text
ws://127.0.0.1:19850/
```

Every request must contain `jsonrpc: "2.0"`, a client-chosen `id`, a string `method`, and optional object `params`. Responses contain either `result` or `error`. See [ERROR_CODES.md](ERROR_CODES.md).

Results reflect the DOM currently rendered by Facebook or Messenger. The extension does not call private APIs, force-load all pagination, or guarantee access to off-screen history.

## Safety classes

| Class | Methods |
| --- | --- |
| Read-only | `read_feed`, `read_notifications`, `get_unread_counts`, `read_profile`, `list_chats`, `list_contacts`, `read_chat`, `list_groups`, `read_group_feed`, `read_post`, `search_in_group`, `search_groups` |
| Navigation-only | `open_facebook`, `open_messenger`, `open_chat` |
| Consequential | `send_reply`, `join_group`, `react_post`, `create_post`, `comment_post` |

Consequential calls require client-side authorization for the exact target. Automated live `send_reply` tests are restricted to a uniquely verified self-chat. `join_group` additionally fails unless `params.confirm` is exactly `true`.

`react_post` likewise requires `params.confirm: true`, an exact validated Facebook post URL, and one explicit `params.type` from `like`, `love`, `haha`, `wow`, `sad`, or `angry`.

`create_post` and `comment_post` require `params.confirm: true` and non-empty text. Creation requires `target: "feed"` or `target: "group"`; the group target also requires `group_id`. Its optional `link` must be HTTP(S). Comments require one validated exact `post_url`.

## Navigation

### `open_facebook`

Creates a new Facebook tab, waits for page completion and content-script readiness, and returns the tab identity.

Params: none.

```json
{"jsonrpc":"2.0","id":1,"method":"open_facebook"}
```

```json
{"jsonrpc":"2.0","id":1,"result":{"success":true,"tab":{"id":101,"url":"https://www.facebook.com/"}}}
```

Errors: `-32000`, `-32002`, `-32003`.

### `open_messenger`

Creates a new Messenger tab and waits for its content script.

Params: none.

```json
{"jsonrpc":"2.0","id":2,"method":"open_messenger"}
```

```json
{"jsonrpc":"2.0","id":2,"result":{"success":true,"tab":{"id":102,"url":"https://www.messenger.com/"}}}
```

Errors: `-32000`, `-32002`, `-32003`.

## Feed

### `read_feed` — read-only

Reuses a visible Facebook tab or opens one, then extracts visible, de-duplicated feed posts.

Params:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `limit` | number | No | Default `20`; clamped to `1..100`. |

```json
{"jsonrpc":"2.0","id":10,"method":"read_feed","params":{"limit":2}}
```

```json
{
  "jsonrpc":"2.0",
  "id":10,
  "result":{
    "posts":[{"id":"https://www.facebook.com/example/posts/42","author":"Example Author","text":"Visible post text","timestamp":"1 hour","permalink":"https://www.facebook.com/example/posts/42"}],
    "count":1,
    "url":"https://www.facebook.com/"
  }
}
```

Errors: `-32602`, `-32000`, `-32002`, `-32003`.

### `read_notifications`, `get_unread_counts`, and `read_profile` — read-only

`read_notifications` navigates to Facebook Notifications and returns visible rows only. Optional `limit` defaults to `20` and is clamped to `1..100`. `get_unread_counts` combines the rendered Facebook notification badge with Messenger's localized rendered chat unread count; it may open the corresponding local tab when absent. `read_profile` navigates to `/me/` by default; optional `profile_url` must be an HTTPS Facebook profile URL.

```json
{"jsonrpc":"2.0","id":11,"method":"read_notifications","params":{"limit":20}}
{"jsonrpc":"2.0","id":12,"method":"get_unread_counts"}
{"jsonrpc":"2.0","id":13,"method":"read_profile","params":{"profile_url":"https://www.facebook.com/example.user"}}
```

Every notification contains required `type`, `text`, `timestamp`, and normalized Facebook `url` fields. Deterministic types include `mention`, `reaction`, `comment`, `friend_request`, `birthday`, and `group`; unmatched rendered rows use `unknown`. Unread counts contain `notifications`, `messages`, and `url`. Profile results contain visible `name`, `bio`, `work[]`, and `education[]`.

### `react_post` — consequential

Navigates to an exact validated post and activates only the requested rendered reaction control. It refuses before navigation unless confirmation and all parameters are valid.

```json
{"jsonrpc":"2.0","id":14,"method":"react_post","params":{"post_url":"https://www.facebook.com/example.user/posts/42","type":"love","confirm":true}}
```

Success returns exactly the reaction acknowledgement fields `reacted: true` and normalized `type`. Errors include `-32602`, page communication errors, and `-32023` when the rendered reaction interaction fails.

### `create_post` and `comment_post` — consequential

`create_post` publishes through one exact rendered create-post dialog on either the signed-in user's feed (`target: "feed"`) or one explicit group (`target: "group"` plus `group_id`). Optional `link` is normalized and appended to the post text. `comment_post` scopes both its editor and submit control to one exact validated post URL. Both refuse before navigation without `confirm: true` and non-empty `text`.

```json
{"jsonrpc":"2.0","id":15,"method":"create_post","params":{"target":"feed","text":"Hello","link":"https://example.com/resource","confirm":true}}
{"jsonrpc":"2.0","id":16,"method":"create_post","params":{"target":"group","group_id":"12345","text":"Hello group","confirm":true}}
{"jsonrpc":"2.0","id":17,"method":"comment_post","params":{"post_url":"https://www.facebook.com/example/posts/42","text":"Thanks","confirm":true}}
```

Success reports `submitted: true`, local `verification`, and `publication_verified: false`. Local editor acknowledgement does not prove server publication or audience visibility. Content failures use `-32024` for creation and `-32025` for comments.

## Messenger

### `list_chats` — read-only

Returns visible, de-duplicated Messenger conversation rows.

Params: optional `limit` (default `30`, clamped to `1..100`).

```json
{"jsonrpc":"2.0","id":20,"method":"list_chats","params":{"limit":10}}
```

```json
{"jsonrpc":"2.0","id":20,"result":{"chats":[{"id":"1001","name":"Saved chat","preview":"Latest visible preview","href":"https://www.messenger.com/t/1001/","unread":true}],"count":1,"url":"https://www.messenger.com/"}}
```

Errors: `-32602`, `-32000`, `-32002`, `-32003`.

### `list_contacts` — read-only

Returns the visible chat list reduced to stable `id` and `name` fields. The result is an array, not an object wrapper.

Params: none.

```json
{"jsonrpc":"2.0","id":21,"method":"list_contacts"}
```

```json
{"jsonrpc":"2.0","id":21,"result":[{"id":"1001","name":"Saved chat"}]}
```

Errors: `-32000`, `-32002`, `-32003`.

### `open_chat` — navigation-only

Selects one visible conversation. Supply exactly one selector. Name matching is case-insensitive exact matching; duplicate names are rejected.

Params:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `chat_id` | string | Exactly one selector | Preferred stable visible conversation ID. |
| `chat_name` | string | Exactly one selector | Must resolve to one visible exact name. |

```json
{"jsonrpc":"2.0","id":22,"method":"open_chat","params":{"chat_id":"1001"}}
```

```json
{"jsonrpc":"2.0","id":22,"result":{"success":true,"chat":{"id":"1001","name":"Saved chat"},"url":"https://www.messenger.com/t/1001/"}}
```

Errors: `-32602`, `-32000`, `-32002`, `-32003`, `-32013`.

### `read_chat` — read-only

Optionally selects a visible chat by ID, then returns messages rendered in the active conversation surface.

Params:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `chat_id` | string | No | If different from the current chat, it must be visible in the conversation list. |
| `limit` | number | No | Default `50`; clamped to `1..200`; returns the last rendered messages. |

```json
{"jsonrpc":"2.0","id":23,"method":"read_chat","params":{"chat_id":"1001","limit":20}}
```

```json
{"jsonrpc":"2.0","id":23,"result":{"chat_id":"1001","messages":[{"id":"mid.1","sender":"Saved chat","text":"Visible message","timestamp":"10:30","ariaLabel":"Saved chat: Visible message"}],"count":1,"url":"https://www.messenger.com/t/1001/"}}
```

Errors: `-32602`, `-32000`, `-32002`, `-32003`, `-32011`.

### `send_reply` — consequential

Optionally selects a visible conversation, fills the composer, and activates Send. Success means local UI acknowledgement only.

Params:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `chat_id` | string | No | Exact visible target; omit only when the client has independently verified the currently open chat. |
| `text` | string | Yes | Non-empty message text. |

```json
{"jsonrpc":"2.0","id":24,"method":"send_reply","params":{"chat_id":"self-chat-id","text":"FB_SELF_SMOKE_123"}}
```

```json
{"jsonrpc":"2.0","id":24,"result":{"submitted":true,"chat_id":"self-chat-id","verification":"composer_cleared","delivery_verified":false}}
```

`verification` is `composer_cleared` or `message_rendered`. Neither proves server delivery, receipt, or read status.

Errors: `-32602`, `-32000`, `-32002`, `-32003`, `-32012`.

## Groups

### `list_groups` — read-only

Navigates the existing Facebook tab to `https://www.facebook.com/groups/` and returns visible joined-group navigation links.

Params: none.

```json
{"jsonrpc":"2.0","id":30,"method":"list_groups"}
```

```json
{"jsonrpc":"2.0","id":30,"result":{"groups":[{"id":"12345","name":"Robotics Lab","member_count":null,"url":"https://www.facebook.com/groups/12345/","last_activity":"2 hours ago"}],"count":1}}
```

`member_count` is `null` when Facebook does not render it in this view. `last_activity` is empty when unavailable.

Errors: `-32000`, `-32002`, `-32003`.

### `read_group_feed` — read-only

Navigates to one group and extracts visible top-level posts. Text, link, image, video, shared-post, and poll cards use the same semantic post envelope; fields absent from a card are returned empty or zero rather than inferred.

Params:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `group_id` | string | Yes | Letters, digits, underscore, dot, or hyphen. |
| `limit` | number | No | Default `20`; clamped to `1..100`. |

```json
{"jsonrpc":"2.0","id":31,"method":"read_group_feed","params":{"group_id":"12345","limit":2}}
```

```json
{"jsonrpc":"2.0","id":31,"result":{"posts":[{"id":"https://www.facebook.com/groups/12345/posts/99/","author":"Example Member","text":"Rendered group post","timestamp":"1 hour","permalink":"https://www.facebook.com/groups/12345/posts/99/","reactions_count":12,"comments_count":3}],"count":1,"url":"https://www.facebook.com/groups/12345/"}}
```

Errors: `-32602`, `-32000`, `-32002`, `-32003`.

### `read_post` — read-only

Navigates to a validated Facebook post URL, expands one visible “See more” control when present, and returns the rendered post plus nested rendered comments.

Params:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `post_url` | string | Yes | HTTPS Facebook post, permalink, video, or reel URL. |
| `comment_limit` | number | No | Default `20`; clamped to `1..100`. |

```json
{"jsonrpc":"2.0","id":32,"method":"read_post","params":{"post_url":"https://www.facebook.com/groups/12345/posts/99/","comment_limit":5}}
```

```json
{
  "jsonrpc":"2.0",
  "id":32,
  "result":{
    "post":{"author":"Example Member","full_text":"Complete rendered text","timestamp":"1 hour","permalink":"https://www.facebook.com/groups/12345/posts/99/","media_urls":["https://scontent.example/media.jpg"],"reactions_count":12,"comments_count":1},
    "comments":[{"author":"Example Commenter","text":"Rendered comment","timestamp":"45 minutes"}],
    "count":1,
    "url":"https://www.facebook.com/groups/12345/posts/99/"
  }
}
```

Errors: `-32602`, `-32000`, `-32002`, `-32003`, `-32022`.

### `search_in_group` — read-only

Navigates to the group's search page and returns only result cards containing a stable Facebook post permalink; profile suggestions are ignored.

Params:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `group_id` | string | Yes | Valid group identifier. |
| `query` | string | Yes | Non-empty search text; URL-encoded by the service worker. |
| `limit` | number | No | Default `20`; clamped to `1..100`. |

```json
{"jsonrpc":"2.0","id":33,"method":"search_in_group","params":{"group_id":"12345","query":"release notes","limit":2}}
```

```json
{"jsonrpc":"2.0","id":33,"result":{"posts":[{"id":"https://www.facebook.com/groups/12345/posts/88/","author":"Example Member","text":"Release notes","timestamp":"Yesterday","permalink":"https://www.facebook.com/groups/12345/posts/88/","reactions_count":0,"comments_count":0}],"count":1,"url":"https://www.facebook.com/groups/12345/search/?q=release%20notes"}}
```

Errors: `-32602`, `-32000`, `-32002`, `-32003`.

### `search_groups` — read-only

Searches Facebook group result cards. It may include public and private results; `privacy` is normalized to `public`, `private`, or `unknown`.

Params: required non-empty `query`; optional `limit` (default `20`, clamped to `1..100`).

```json
{"jsonrpc":"2.0","id":34,"method":"search_groups","params":{"query":"robotics","limit":2}}
```

```json
{"jsonrpc":"2.0","id":34,"result":{"groups":[{"id":"robot.club","name":"Robot Club","member_count":46000,"url":"https://www.facebook.com/groups/robot.club/","description":"20+ posts per day","privacy":"public","category":"Science and technology"}],"count":1}}
```

`description` and `category` are empty strings when the card does not render them.

Errors: `-32602`, `-32000`, `-32002`, `-32003`.

### `join_group` — consequential

Navigates to exactly one validated group and clicks an exact visible `Join`, `Join Group`, `เข้าร่วม`, or `เข้าร่วมกลุ่ม` control. It never chooses a search result automatically.

Params:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `group_id` | string | Exactly one selector | Valid group identifier. |
| `group_url` | string | Exactly one selector | Canonical HTTPS Facebook URL with path `/groups/<id>/`. |
| `confirm` | boolean | Yes | Must be exactly `true`, after client-side confirmation for this target. |

```json
{"jsonrpc":"2.0","id":35,"method":"join_group","params":{"group_id":"robot.club","confirm":true}}
```

Immediate join:

```json
{"jsonrpc":"2.0","id":35,"result":{"joined":true,"group_name":"Robot Club"}}
```

Private group awaiting approval:

```json
{"jsonrpc":"2.0","id":35,"result":{"joined":false,"pending":true,"reason":"requires admin approval","group_name":"Private Robot Club"}}
```

No usable control or no acknowledgement returns `joined:false`, `pending:false`, a `reason`, and `group_name` rather than claiming success.

Errors: `-32602`, `-32000`, `-32002`, `-32003`, `-32021`.
