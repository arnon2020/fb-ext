# FB-EXT Progress

## Extension: FB Control (Local AI Bridge)
**Repo:** arnon2020/fb-ext
**Extension ID:** bbfgcblmbpkmgpihncnajcpbdnpejpfd
**Bridge:** ws://127.0.0.1:19850/

## Phase 1 — Core + Groups (COMPLETE, merged to main)

### Core Methods (original)
| Method | Status | Verified |
|--------|--------|----------|
| read_feed | PASS | live count=1, author+text+timestamp |
| list_chats | PASS | live count=22 conversations |
| read_chat | PASS | live count=6 messages (self-chat) |
| send_reply | PASS | submitted:true, composer_cleared, round-trip verified |
| open_facebook | PASS | navigation works |
| open_messenger | PASS | navigation works |
| open_chat | PASS | opens specific chat |
| list_contacts | PASS | returns contacts |

### Groups Methods
| Method | Status | Verified |
|--------|--------|----------|
| list_groups | PASS | live count=13 groups (all matched DOM) |
| read_group_feed | PASS | count=3 posts, author+text+permalink |
| read_post | PASS | full_text+media+comments |
| search_in_group | PASS | valid zero result (query=test) |
| search_groups | PASS | count=5, all public with member counts |
| join_group | SKIP | consequential, no confirmed target |

### Bug Fixes
- read_chat selector: fixed (0 → 6 messages)
- send_reply composer: fixed (React controlled editor native events)
- list_chats selector: fixed (1 → 22 conversations)

### Commits (merged to main)
- dc6357e fix: support current Messenger DOM
- ebc558c docs: add developer and user guides
- 8f33698 feat: add Facebook Groups RPC methods

## Phase 2 — Interaction Features (IN PROGRESS)

### Tier 1: Interaction (consequential)
| Method | Status |
|--------|--------|
| create_post | IN PROGRESS |
| comment_post | IN PROGRESS |
| react_post | IN PROGRESS |

### Tier 2: Awareness
| Method | Status |
|--------|--------|
| read_notifications | IN PROGRESS |
| get_unread_counts | IN PROGRESS |
| read_profile | IN PROGRESS |

### Safety Constraints
- Write features: test in self-chat ONLY
- No posting/commenting/reacting in public groups without user approval
- No sending messages to other people

## Environment
- Chrome: stable 149, CDP port 9222, user-data-dir=/tmp/chrome-fb-team3
- FB Profile: Default (arnon.phe@gmail.com, Phetcharat Arnon)
- Native messaging: installed (all config dirs)
- Bridge: extensionConnected=true

## Team: fb-ext-fix
- 5 seats: lead (codex), copilot (codex), exec-1 (codex), exec-2 (codex), check (thclaws)
- Copilot cron: every 15min
- Permstall watcher: running
