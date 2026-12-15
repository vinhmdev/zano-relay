# ADR-0007: On-demand local config UI, send policy in the database, and drafts

- Status: **proposed**; **phase A built** 2026-12-10 (the `web` command and server, overview, login, sync and phone
  sync, read-only connections and ping targets: see "Phase A, as built"). **Amended 2026-12-10 by the owner**: no launch
  ticket, no session token, no `ui link`; a plain URL on a stable port and a "Tắt trang" button (§1, §3); the command
  `ui` is renamed `web`, with no alias (`ui` is an unknown command); the page is never a launchd job and never started
  by default; and a launchd job counts as an instance's only when it runs that instance's config and data dir (§17, QA F1). Send policy,
  agent-app writes and ping-target writes wait for the owner's choices in "Open questions". **Drafts built
  2026-12-11** (text only, approved on the config page; see "Drafts, as built"). **Send modes built 2026-12-12**
  (per-conversation Cho phép / Chỉ nháp / Chặn, group trigger, "Ẩn khỏi agent", the "Quyền gửi" screen and CLI
  `policy`; the owner's answers to Q3 to Q10 of 2026-12-12; see "Send modes, as built"). **Routing rule confirmed by the
  owner 2026-12-14**: an agent's `send_message` into Chỉ nháp becomes a draft instead of being refused, and the agent
  draft tools `create_draft`, `edit_draft`, `discard_draft` are removed (see "Send modes, as built", routing rule).
  **Cloud review built 2026-12-14** on top of send modes (a notice per draft in "Cloud của tôi", "ok" sends, "huỷ"
  discards; see "Cloud review, as built"). **The rest of phase B built 2026-12-15** (send log, ping targets edited on
  the page, agent-app writes, the page upgrades an older database only when the owner asks; see "Rest of phase B, as built").
- **Amended 2026-12-11 by [ADR-0010](ADR-0010-send-switch-on-page-and-cli.md)**: the send switch is `send.enabled` in
  config.yaml, re-read on every write and flipped from the page (Tổng quan) and `config send on|off`; the separate
  database "MCP send switch" (`send_settings.is_mcp_send_enabled`) of §4 is dropped, and no MCP tool reads or changes the
  switch. Per-conversation modes (§4 to §7) are unchanged.
- Date: 2026-12-10
- Deciders: Vinh (owner). Requirements and decisions relayed by Claude Project Manager (its item 158) on 2026-12-10
  in six messages: the original brief; the UI runs only when called; the UI is for login and config; drafts are
  approved in the UI and in "Cloud của tôi", with the meaning of the three modes; ping targets for users outside Orca;
  a screen to connect agent apps and manage ping targets.
  Written by Claude Solution Architect.
- Number: 0006 is left for the follow-up rename ADR announced in [ADR-0005](ADR-0005-named-instances-one-account-each.md);
  renumber at merge if that changes.
- Related: [ADR-0002](ADR-0002-single-listener-daemon.md) (one listener owner, shared state through SQLite, write tools),
  [ADR-0003](ADR-0003-per-user-data-dir-and-daemon-exit-codes.md) (exit codes, launchd),
  [ADR-0004](ADR-0004-webhook-notifications.md) (webhook outbox), [ADR-0005](ADR-0005-named-instances-one-account-each.md)
  (instances), [glossary](../glossary.md), [domain-map](../domain-map.md), API contract
  [`contracts/config_ui_api.openapi.yaml`](../../contracts/config_ui_api.openapi.yaml), owner summary (Vietnamese)
  [`docs/proposals/config_ui_owner_summary.md`](../proposals/config_ui_owner_summary.md).

## Context

Zano-relay is a Zalo wrapper exposed as MCP, so the owner's agents can read, draft and (where allowed) reply. It is not a
Zalo client. The owner wants a small local web page for what agents should not decide: logging in, keeping the archive
in sync, and saying which conversations agents may write to and how.

Fixed by the owner (2026-12-10):

1. The page runs on **localhost only**, ships inside the package, and is **not started by install or `npx`**. It runs
   only when the user types a command (`zano-relay web`, named `ui` until 2026-12-10), opens the browser, and **stops
   on Ctrl+C**. The 24/7 daemon and MCP stay separate processes.
2. It covers: **login** (Zalo QR shown in the page), **sync** (sync now, last sync, pull history from the phone), a
   **master switch** "allow sending via MCP", and a **per-conversation mode**: allow / draft / block (meanings in §6:
   allow and draft both ping agents, block pings nobody and allows nothing); for groups also *reply only when I am
   tagged* or *when someone clearly needs my answer* (an AI judges).
3. **Enforcement lives in Zano-relay** (the MCP write tools and the outbound use case), never in the agents.
4. Remote access (Tailscale) is later; the design must leave room for it.
5. Drafts are approved in **two places**: the owner's Zalo "Cloud của tôi" (instant: reply to the notice) and a drafts
   screen in the on-demand UI (batch view). Not in the agent chat (§7).
6. Users outside Orca need a way for agents to learn about new messages (§8).
7. The UI connects Zano-relay to the user's agent apps (Claude, Codex, Orca and others) and manages each instance's
   ping targets (§9, §10).

Verified state of the code (the multi-instance branch at `9606095`):

| Fact | Where |
|---|---|
| Every Zalo write goes through `ExecuteOutboundActionUseCase.execute`: `send.enabled` → conversation found → allowlist by `zalo_thread_id` → action checks → dry run → rate limit reserve (`send_attempts`, one transaction) → account check → shared pacing → zca-js call → audit | `src/domains/messaging/outbound/usecases/execute_outbound_action_usecase.ts` |
| Write tools (`send_message`, `send_image`, `send_file`, `react_to_message`, `undo_message`, `mark_conversation_read`) are **registered only when `send.enabled` is true at process start** | `src/bootstrap/mcp_module.ts` (`createServer`) |
| `send.allowlist` lives in `config.yaml`; name entries are frozen once into `allowlist_bindings`; the resolver re-reads bindings on every write | `resolve_allowlist_usecase.ts`, migration `0003` |
| Config is read once per process (`AppConfig`); each agent's stdio MCP is its own long-lived process | `src/shared/config/app_config.ts`, ADR-0002 |
| Login is `LoginWithQrUseCase` with an `onQr(png)` callback (today: terminal + `qr.png`) | `src/domains/identity/session/usecases/login_with_qr_usecase.ts` |
| Phone sync needs the listener; in a process without the lease the tool refuses; CLI `sync --phone-sync` takes the lease when it is free | ADR-0002 §1, §4 |
| `sync_now` is HTTP-only and runs in the calling process, exclusive per account through `sync_runs` | ADR-0002 §3 |
| The HTTP MCP checks `Host` and accepts any local `Origin` (any port) plus a bearer token | `McpModule.serveHttp` |
| Mentions are stored per message (`message_mentions.mentioned_uid`, `'-1'` = @All); quotes are stored on the message (`quote_msg_id`, `quote_cli_msg_id`) | migration `0001` |
| The webhook filter is `NotificationRuleService.isNotifiable`: only `listen` / `old_messages` rows, own messages only with `include_self`, conversations `all` or a list of thread ids; batches carry `mentions_self` | `src/domains/notification/webhook/services/notification_rule_service.ts` |
| The owner's live default instance today: `send.enabled: false`, `send.dry_run: false`, `per_minute: 2`, `per_hour: 5`, a non-empty `send.allowlist`, `http.enabled: false`, no `notify` section (webhook off); no named instance exists yet | the default instance's `config.yaml`, read 2026-12-10 (token lines not read) |
| The npm package is `private: true`, its CLI bin installed with `npm link`; `files` ships `dist` and `migrations` | `package.json`, README |

## Decisions

### 1. The config UI is a short-lived CLI process, a client of the database like any other command

- New command `zano-relay web [--instance <n>] [--port <p>] [--no-open]` (registered in `src/bootstrap/ui_module.ts`,
  same reason as KV-07: it composes many features). Users run it as `npx github:vinhmdev/zano-relay web` or `make web`.
  It was `ui` until the owner renamed it on 2026-12-10, with no alias: `zano-relay ui` is now an unknown command.
  Internal names keep `ui` (`ui_module.ts`, `UiModule`, `apps/config_ui`, `dist/ui`, `ui:*` npm scripts, `make ui-check`
  and `ui-size` for developers, `phone_sync_requests.run_by = 'ui'`): they name the code, not the command.
- It opens the instance databases (WAL, `busy_timeout`) exactly like `stats` or a stdio MCP process, serves the page and
  the API on `127.0.0.1`, opens the browser (`open <url>` on macOS) and runs in the foreground. Ctrl+C (SIGINT) or
  SIGTERM closes the HTTP server, aborts running work through an `AbortSignal`, closes Zalo clients and databases, and
  exits 0. Nothing it starts survives it.
- It **never holds the listener lease while the daemon runs** (ADR-0002 stays intact). Work that needs the listener is
  handed to the daemon through the database (§5); when no daemon holds the lease, the UI may take it for the duration
  of one phone sync, exactly as `sync --phone-sync` does today.
- Port (amended 2026-12-10, owner decision): **a stable port, `DEFAULT_UI_PORT` = 8760** (`src/bootstrap/ui_module.ts`),
  the same on every run so a bookmarked `http://127.0.0.1:8760/` keeps working; `--port` / `make web PORT=` pins another
  one (1024–65535, same check as `http.port`). 8760 sits below the HTTP MCP range (8765 for the default instance,
  8766 upward for named ones), so it never clashes with a daemon. **A busy port is an error** (exit 78, a Vietnamese
  message naming the port and how to pick another); the UI never falls back to a random port, because a moving address
  is what made links go stale. (Was: a random free port, with links minted per run.)
- The terminal prints the plain URL (`http://127.0.0.1:<port>/`, no fragment, no ticket), the instance list, and how to
  stop it. It stops on Ctrl+C, SIGTERM or `POST /api/v1/shutdown` (the page's **Tắt trang** button), all through the same
  graceful close; the page then shows "Đã tắt trang cấu hình" and how to start it again (`make web` / `zano-relay web`).
- `install`, `npm link`, `npx` and the daemon never start it, and **it is never put under launchd** (owner decision
  2026-12-10): only the daemon is a launchd job. The daemon's launchd job is unchanged.

**Alternatives.** *The daemon serves the UI* (always on): rejected by the owner (keep it light, nothing listening when
not needed). *A separate long-running UI service*: same objection, plus another launchd job.

### 2. One UI process serves every instance; every API path names its instance

ADR-0005 keeps instances physically separate. The UI respects that by opening each instance through the same resolver
the CLI uses (`CliContextAdapter.resolveContext(instance)`: config, marker and clash checks), lazily, one database
handle and at most one Zalo client per instance, never shared. Every API path is
`/api/v1/instances/{instance}/…`; no endpoint mixes two instances. The page shows the instance name and the account's
display name and Zalo uid in the header of every screen, and every write request repeats the instance in its path.

`--instance <n>` (or `make web NAME=`, or `$ZANO_RELAY_INSTANCE`) only chooses the screen opened first: `GET /instances`
returns it as `start_instance`; without one the page opens on the instance it remembers, else the default one. The
printed URL carries no `instance=` parameter (it used to, and nothing read it; QA observation 2026-12-10). An instance whose config is broken or whose data dir clashes is
listed with its error and cannot be opened (same rules and messages as `instances`).

**Alternative.** *One UI process per instance* (`zano-relay web --instance work` again for each account): simpler
isolation, but no real switcher, one port and one tab per account. Rejected: the per-request scoping above gives the
same isolation with one command.

### 3. Local protection: loopback only, exact Host, same-origin writes (amended 2026-12-10)

**Owner decision 2026-12-10:** drop the single-use launch ticket, the session token, `zano-relay ui link` and
`make ui-link`, with every endpoint and screen tied to them (`POST /session`, `POST /control/v1/links`, the control
file, the "Liên kết đã hết hạn" screen). The page is a plain URL on a stable port (§1). Why: links went stale (120 s,
one use, a new port each run), a pasted link was ignored until reload (QA F2, now moot), and the owner is the only user
of the Mac; the ticket protected against a reader of shell or browser history, which on a single-user Mac is the owner.

Threats that remain on localhost, and what answers each:

- **Another web page in the owner's browser** (CSRF): every non-GET `/api/` request must carry `Origin` exactly equal
  to the page's own origin (`http://<Host it used>`, same port; a missing, `null` or other-port Origin is refused),
  `Sec-Fetch-Site: same-origin` (a missing one is refused), and the body must be `Content-Type: application/json`, so
  a cross-site `fetch` needs a CORS preflight that is never answered (no CORS headers are ever sent) and a plain HTML
  form cannot produce it. These checks guard every state-changing route: `POST …/login`, `POST …/daemon/restart`,
  `POST /shutdown`, sync and phone sync. Tests post to each with a foreign Origin, another local port, a
  missing Origin, `Sec-Fetch-Site: cross-site` or missing, a foreign Host and a non-JSON type, and check nothing ran.
- **Reading data cross-site**: the browser's same-origin policy already hides the API's answers from other pages (no
  CORS); a GET to `/api/` that says `Sec-Fetch-Site` other than `same-origin` or `none` is refused anyway, and every response
  carries `Cross-Origin-Resource-Policy: same-origin` (no embedding the QR in another page).
- **DNS rebinding**: `Host` must be exactly `127.0.0.1:<port>` or `localhost:<port>`, on every request.
- **Other machines**: the server binds `127.0.0.1` only.
- **Framing and injection**: `Content-Security-Policy: default-src 'self'; img-src 'self' data:; frame-ancestors
  'none'; base-uri 'none'; form-action 'self'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`, `Cache-Control: no-store` on `/api/`. No cookies.
- Body limit 64 KiB, JSON only (415 otherwise).
- Several tabs may be open at once; writes use versions (§13) so two tabs never overwrite each other silently.

What it no longer stops: **another local program running as the owner** can call the API (it could already read
`session.json` and `config.yaml`; see "What Zano-relay cannot protect against"), and so can another macOS user on the
same Mac while `web` runs (it listens on loopback, which every local user reaches). The owner accepted both: the UI runs
only when the owner calls it and stops with Ctrl+C or Tắt trang. Because of this, **no endpoint returns a secret in
full** (review 2026-12-10): a local process sets its own `Host` and `Origin`, so an HTTP answer is not owner-only. The
former `POST /agent-apps/{app}/snippet/copy` returned the whole `http.token` (which `config.yaml`, mode 0600, keeps from
other users) and is removed; see §9.

Also accepted: **another local user can take the stable port first** (8760, or the `--port` given) and serve a
lookalike page, for example its own Zalo login QR, so the owner scans a QR that logs a session into someone else's
process (QR impersonation). Loopback has no server identity to check. What limits it: `web` never moves to another
port; when the port is taken it refuses to start and says so, shows how to see which program holds it
(`lsof -nP -iTCP:<port> -sTCP:LISTEN`) and how to pick another, and never tells the owner to open that address. On a
single-user Mac (the owner's setup) there is no other local user.

**Alternatives.** *Keep the ticket* (the design until 2026-12-10, with `ui link --ttl` for links sent through chat):
rejected by the owner, see above. *Cookie session*: sent to every `127.0.0.1` port and needs CSRF tokens; rejected.
*Reuse `http.token`*: a long-lived secret in a URL leaks to history; rejected. *CORS allow-list*: nothing needs another
origin; no CORS at all is simpler and stricter.

### 4. Send policy moves into the database; `config.yaml` keeps only the installation ceiling and the limits

The owner wants to change modes from a page, and changes must reach every running agent at once. Config is read once
per process and edited by hand; agents' stdio processes would keep the old file content until restarted, and editing
YAML from a web page would drop comments and touch a file that holds the HTTP token. Therefore:

| Setting | Source of truth | Read | Who changes it |
|---|---|---|---|
| `send.enabled` (**send ceiling**) | `config.yaml` | process start (registers write and draft tools) | owner, by hand; UI shows it read-only with the line to change |
| `send.dry_run`, `send.per_minute`, `send.per_hour`, `send.upload_dirs` | `config.yaml` | process start | owner, by hand; UI shows them read-only |
| **MCP send switch** (allow sending via MCP) | DB `send_settings.is_mcp_send_enabled` | every write | UI (and CLI `policy`) |
| Default mode for 1-1 chats and for groups, default group trigger | DB `send_settings` | every write | UI, CLI |
| Per-conversation **send mode** and **group trigger** | DB `conversation_policies` | every write | UI, CLI |
| `send.allowlist` | **imported once** into `conversation_policies`, then ignored | — | — |

- **Rule: no MCP tool can change any of these.** Agents can read their effective policy (`get_policy`), never write it.
- **Import (one time, per instance)**, in code because SQL cannot read YAML: on the first start after the migration,
  `ImportAllowlistUseCase` turns each `send.allowlist` entry into a `conversation_policies` row with mode `auto_send`
  (digit entries as they are; name entries through their existing `allowlist_bindings` row, or bound now under the same
  "exactly one match" rule; unresolved names are reported and skipped), and sets `is_mcp_send_enabled` to the current
  `send.enabled`. It records `allowlist_import_hash` and the time. So the live setup behaves exactly as before.
- After the import, a `send.allowlist` whose hash differs from the imported one is **ignored with a warning** on every
  start ("send.allowlist trong config không còn dùng; đặt trong `zano-relay web` hoặc `zano-relay policy`"), and the
  example config drops the key. `allowlist_bindings` stays as read-only history; CLI `allowlist` is replaced by
  `zano-relay policy list|set` so everything the UI does is also possible without a browser.
- Policies are keyed by **(`account_id`, `thread_type`, `zalo_thread_id`)**, never by `conversation_id` or a name (the
  rule ADR-0002 §5 set for the allowlist). The UI addresses a conversation by its `conversation_id` inside one instance;
  the server maps it to the thread id before writing.

**Alternatives.** *Config stays the source; the UI rewrites `config.yaml`*: running agents keep stale rules until
restarted, comments are lost, and a browser gets write access to the token file; rejected. *Both, merged*: two places
to look for one permission, and a stale config entry would silently re-allow a conversation; rejected.

### 5. Sync and phone sync from the UI

- **Sync now** runs `SyncNowUseCase` in the UI process over HTTP only (ADR-0002 §3), with the same `sync_runs`
  exclusivity. The page polls the run (`GET …/sync-runs/{id}`). Ctrl+C stops it; it resumes from `sync_state`
  checkpoints next time.
- **Pull history from the phone** needs the listener. New table `phone_sync_requests` (owned by new feature
  `sync/phone_sync_requests`): the UI inserts a `queued` row; the daemon polls the table **every 3 s** while it holds
  the lease (one indexed query; amended in phase A, simpler than tying it to the heartbeat and fast enough for a
  person waiting at the page) and runs it with its own listener
  (the `listenerRunning` path of `RunAccountSyncUseCase` / `ZcaClientAdapter.syncFromPhone`), writing `running` → `done` / `error` with the summary (the `sync_runs` words). The page tells the owner
  to **tap confirm on the phone** and polls the row.
  - When no live daemon holds the lease, the UI takes the lease for that one phone sync, as `sync --phone-sync` does.
  - A request not started within 60 s is marked `error` ("tiến trình nền không nhận yêu cầu trong 60 giây") the next
    time anyone reads or writes the queue. If the daemon is busy with its periodic sync when it claims the request, it
    puts it back in the queue and tries again on the next poll, until that limit.
  - With `listen` (or another phone sync) on the lease the request is refused at once (409 `busy`).
  - This is a narrow amendment of ADR-0002 §2 ("no IPC"): the queue exists only for work that **must** run in the
    lease holder. `sync_now` stays direct.
- The sync screen shows the last runs (`sync_runs`), periodic-sync settings, and per-conversation coverage
  (`get_sync_status` data).
- *Refined by [ADR-0009](ADR-0009-phone-sync-range.md) (2026-12-10):* the phone sync range is no longer a 1/7/30-day
  select; the owner gives any number of days, a start date, or all history, and the runner writes progress to the
  request row (`progress_json`, migration 0008).

**Alternative.** *Call the daemon's HTTP MCP `sync_from_phone`*: reuses a contract, but HTTP is off in the owner's live
config and would have to be turned on with a token just for this; rejected as the default path.

### 6. Send modes, what they mean, and the one gate sequence every write passes

The owner fixed the meaning of the three modes on 2026-12-10. Each conversation has one mode (its own row in
`conversation_policies`, or the default for its type):

| Mode (UI) | Code | New incoming messages ping agents (§8) | Agent may send directly | Agent may draft | Owner approves drafts |
|---|---|---|---|---|---|
| Cho phép | `auto_send` | yes | yes (if the MCP send switch is on) | yes | — |
| Chỉ nháp | `draft_only` | yes | no: `send_message` becomes a draft | yes | in the UI or in "Cloud của tôi" (§7) |
| Chặn | `blocked` | **no** | no | no | — |

For groups the **group trigger** narrows both the ping and the agent's right to act: `mention_only` pings and allows
acting only on messages that mention the owner; `needs_answer` pings on every message, an AI decides whether the
owner is needed, and when the anchor message does not mention him the agent may only draft (Zano-relay cannot check an
AI's judgement).

`ExecuteOutboundActionUseCase` gains an `origin` (`mcp`, `owner_ui`, `owner_zalo`, `system`) and reads the policy on
every call. The order:

1. **Send ceiling**: `send.enabled` false → refused for every origin (no write or draft tool is registered either).
2. Conversation found and owned by the logged-in account (existing).
3. **The owner's Cloud conversation is never a target for `mcp`** (hard rule, not a setting): agents cannot post into
   the approval channel (§7.2). Only origin `system` writes there.
4. **Send mode**:
   - `blocked` → refused for every origin (setting a conversation to `blocked` also discards its pending drafts, §7.4).
   - origin `mcp`: MCP send switch off → refused. `draft_only` → `send_message` becomes a draft (attempt status
     `drafted`, the tool returns `draft_id`); `send_image`, `send_file`, `react_to_message`, `undo_message`,
     `mark_conversation_read` → refused ("chỉ nháp"). `auto_send` → continue.
   - origins `owner_ui` and `owner_zalo` (an approved draft): allowed in `auto_send` and `draft_only`, **regardless of
     the MCP send switch** (the owner is the approval; Q3).
5. **Group trigger** (groups, origin `mcp`, `send_message` and `create_draft`; both gain an `in_response_to` argument):
   `in_response_to` is mandatory and must name an incoming message of that group (same conversation, sent by another
   person; **amended 2026-12-15**: the former 24 h age limit `GROUP_ANCHOR_MAX_AGE_MS` was removed for all send modes —
   `draft_only`, `auto_send`, and `dry_run` — because it was purely a Zano-relay policy, not a `zca-js`/Zalo constraint,
   while mandatory `in_response_to` stays). `mention_only`: it must mention the
   owner (`message_mentions.mentioned_uid` = the account's Zalo uid; `@All` does not count unless Q5 says so), else
   refused. `needs_answer`: with a mention the mode applies; without one, only a draft is allowed.
6. `dry_run` (config or per call), rate limits, account check, pacing, zca-js call, audit, store the sent message: all
   unchanged, for every origin. Approved drafts go to people, so they count against `per_minute` / `per_hour` (today
   2 / 5 in the live config: Q8). Notices to the owner's own Cloud (origin `system`) do not; they have their own cap
   (§7.2).

`send_attempts` gets `origin`, `draft_id` and the status `drafted` (table rebuild, same procedure as migration 0003).

### 7. Drafts: stored by Zano-relay, approved in "Cloud của tôi" (instant) or in the UI (batch view)

Owner decision 2026-12-10: drafts are reviewed **both** in Zalo "Cloud của tôi" and in a drafts screen of the
on-demand UI; approving inside the agent chat is not a path. The UI runs only on command, so **Cloud is the instant
channel and the UI is the batch view**. Both act on the same `drafts` rows; whichever acts first wins (`version`).

#### 7.1 The draft and the agent's tools

A **draft** is a text reply an agent proposes for one conversation (with optional mentions and quote). v1 is text only
(Q6). It expires after 24 h. At most 3 pending drafts per conversation and 60 new drafts per hour per account.

MCP tools (registered when the send ceiling is on):

| Tool | Does | Touches Zalo |
|---|---|---|
| `get_policy(conversation?)` | Ceiling, MCP send switch, dry run, limits left; for a conversation its mode, trigger, and what `send_message` would do (`send` / `draft` / `refuse`) | no |
| `create_draft(conversation, text, mentions?, quote?, in_response_to?, reason)` | Stores a pending draft after the checks of §6 | no (the daemon then posts a notice to Cloud) |
| `list_drafts(status?, conversation?)` | The agent sees what happened to its drafts (sent as is, sent edited, discarded and why) | no |
| `edit_draft(draft_id, text, version)` | Revises a **pending** draft (new information arrived); a new Cloud notice replaces the old | no |
| `discard_draft(draft_id, reason?)` | Withdraws a pending draft | no |

There is **no `send_draft` tool**: an agent cannot approve anything. Approval exists only in the two owner channels.

#### 7.2 Getting a draft into "Cloud của tôi"

> As built (2026-12-12): "Cloud của tôi" is not the own-uid thread; its id is learnt from a line the owner types there
> once. See "Cloud review, as built".

- The **daemon** posts the notices (it is 24/7 and is the only process that hears the owner's replies over the
  listener). It looks for pending drafts without a notice every 3 s (one indexed query; the drafts table is the outbox,
  like `webhook_deliveries` in ADR-0004) and sends the notice as origin `system` to the account's own Cloud
  conversation, then stores the notice's `msgId` / `cliMsgId` on the draft. Without a daemon, drafts wait; the UI
  still shows them, and notices go out when the daemon is back (only for drafts still pending and not expired).
- Notice text (Vietnamese, plain):

  ```
  Nháp K7Q · Nhóm "Gia đình" · trả lời chị Lan (10:42)
  » tối nay mấy giờ về?
  ——
  Khoảng 7h anh về nhé.
  ——
  Trả lời tin này: "ok" để gửi · viết câu khác để gửi câu đó · "bỏ" để hủy
  ```

- **Short code**: 3 characters from an alphabet without look-alikes (`ACDEFHJKMNPRTVWXY3479`), unique among the
  account's open drafts, stored in `drafts.short_code`.
- **Cap**: at most 20 notices per hour per account; above that, or when more than 5 notices would go out within 10
  minutes, one digest ("6 nháp mới, mở `zano-relay web` hoặc trả lời mã: K7Q, M3X, …") replaces the individual
  notices. The owner's live limits (2/min, 5/h) are for messages to people and do not apply here.
- **UNVERIFIED, must be proved on a real account before building**: that "Cloud của tôi" is the 1-1 thread whose id is
  the account's own uid, that zca-js `sendMessage` to it works, and that the listener (`selfListen`) delivers the
  owner's replies typed there on the phone, with the quote fields (`quote_msg_id`, `quote_cli_msg_id`, which the
  `messages` table already stores) set. If any of these fails, the fallback is a Zalo group that holds only the owner
  and the account (the group's id set in the UI). This is spike S1 in "Before building".

#### 7.3 Mapping a reply in Cloud back to its draft

> Replaced as built (2026-12-12): only a quote-reply to the current notice counts, with exactly two commands, "ok" and
> "huỷ"; no codes in replies, no custom text, no grace period, no recall or edit. See "Cloud review, as built".

The daemon's listener sees every message in the Cloud conversation. A message counts as an **owner reply** only if it
is from the account's own uid **and** its `msgId` is not one Zano-relay sent (`send_attempts.result_msg_id`,
`drafts.cloud_msg_id`); this is what tells the owner typing on his phone apart from Zano-relay's own posts, since both
come from the same account. The draft is found by, in order:

1. **Quote**: the reply quotes a notice (`quote_msg_id` or `quote_cli_msg_id` equals a draft's notice ids). Most
   reliable: the owner long-presses the notice and taps Reply.
2. **Short code**: the reply starts with a code of an open draft (`K7Q ok`, `k7q bỏ`, `K7Q Khoảng 8h nhé`; case and
   diacritics folded).
3. **Only one open draft** whose notice went out in the last 30 minutes: a bare reply goes to it.
4. Anything else is left alone (it may be a normal note to himself). If it looks like a command (`ok`, `gửi`, `bỏ`,
   `hủy`) and several drafts are open, Zano-relay answers in Cloud: "Có 3 nháp đang chờ, hãy trả lời đúng tin nháp
   hoặc ghi mã".

What the reply means (after removing the code):

| Reply (folded) | Action |
|---|---|
| `ok`, `gửi`, `gui`, `g`, `👍` | send the draft's text as is |
| `bỏ`, `hủy`, `huy`, `x` | discard (`decided_via = owner_zalo`) |
| `ok!` | send even though newer messages arrived (see below) |
| any other text | **send that text instead** (the owner's own reply based on the draft); `original_text` keeps the agent's version |

- **Grace period**: the send happens 10 s after the reply (`drafts.send_after`). If the owner recalls ("thu hồi") or
  edits his reply in that window (`message_events`), the draft goes back to pending (recall) or uses the edited text
  (edit). This covers typos, because any non-command text is sent as written. Zano-relay then confirms in Cloud with a
  short line quoting the notice: "Đã gửi tới Gia đình" or why not (limit, dry run, block, failure).
- **Stale draft**: if incoming messages arrived in the conversation after the draft, `ok` is not enough: Zano-relay
  answers "Có 2 tin mới sau nháp này; trả lời `ok!` để vẫn gửi" and the draft stays pending.
- A reply to a draft that is no longer open gets "Nháp này đã được xử lý lúc … (gửi trên trang / đã hủy vì anh đã tự
  trả lời)" and does nothing else.
- Replies are matched only while the daemon runs (the listener hears them). Replies typed while it is down are seen by
  catch-up when it reconnects; replies older than the draft's expiry are ignored with the same "đã xử lý" answer.

#### 7.4 Drafts that close themselves

- **The owner already replied himself** in the target conversation (a message from his uid there, after the draft was
  created, that Zano-relay did not send): every pending draft of that conversation is discarded with reason
  `owner_replied`. No Cloud message is posted (no noise); a later reply to its notice gets the "đã xử lý" answer.
- **The conversation is set to `blocked`**: its pending drafts are discarded with reason `blocked`.
- **Expiry** (24 h): `expired`.
- **Agent** `discard_draft`, or an `edit_draft` that replaces it.

#### 7.5 The drafts screen in the UI (batch view)

List of open drafts, oldest first, grouped by conversation, each with the conversation's last messages around the
anchor, the agent's reason, "N new messages since", and **Send / Edit and send / Discard**. Sending runs in the UI
process (text sends are HTTP-only, ADR-0002) as origin `owner_ui`. A closed-drafts tab shows what happened to each
(sent as is, sent edited, discarded and why), which is also the material for learning how the owner writes (item 122).

#### 7.6 Why both channels and what each proves

Both are owner-only: the UI needs the owner to start `web` and a browser on this Mac; a Cloud reply needs a device
logged in to the owner's Zalo account. Agents cannot fake either: no MCP tool approves, MCP cannot write to the Cloud
conversation (§6 step 3), and Zano-relay's own posts are excluded by msg id. An agent with shell access as the owner's
macOS user is outside this model (see below).

**Rejected: approval inside the agent chat** (a `send_draft` tool behind the MCP client's "ask every time"): Zano-relay
cannot tell a human click from an auto-approved call, so "draft only" would depend on each client's settings. Dropped
by the owner as a path.

### 8. Ping targets: how an agent learns there is a new message

MCP is **pull-only** for an idle client: a server cannot start a conversation in Claude Desktop, an idle Claude Code
session or Antigravity. Something outside the MCP connection has to start the agent. The webhook (ADR-0004) is the
existing push; this ADR makes the send mode its filter.

#### 8.1 The mode is the notification filter

- `NotificationRuleService.isNotifiable` reads the conversation's effective policy (through the `messaging/outbound`
  public surface): `blocked` → never; groups with `mention_only` → only messages that mention the owner (a batch is
  opened only by such a message); `needs_answer` and 1-1 → every incoming message, as today. The check runs when a
  message is recorded **and again when the batch closes**, so a conversation blocked meanwhile sends nothing.
- `notify.conversations` in config stops being read: the mode replaces it. When a config still holds a list, the
  import step does **not** turn it into blocks (a list of who to ping is not a list of who to block); it logs a warning
  naming the conversations, and the owner sets modes in the UI. The owner's live config has no
  `notify` section (webhook off), so nothing changes for him today.
- Payload (additive to ADR-0004 and ADR-0005 §6): `send_mode` and `group_trigger` of the conversation, so the agent
  knows at once whether to send or draft. `mentions_self` already exists.
- The owner's Cloud conversation never pings (Zano-relay's notices and his replies there are not "new messages" for
  agents).

#### 8.2 Options for users who are not on Orca

| | (1) Generic webhook | (2) Built-in runner | (3) Pull mode | (4) Claude Code channel |
|---|---|---|---|---|
| What | Zano-relay POSTs to a URL: Orca automation, n8n, Make, a small script | Zano-relay itself starts an agent run per batch: a configured command or the Claude Agent SDK | No ping; the user asks "có tin mới không?" and the agent reads unread messages via MCP | Zano-relay's stdio MCP server declares the `claude/channel` capability and pushes each batch into a **running** Claude Code session |
| Works today | yes (ADR-0004) | no | almost (needs a `list_unread` tool) | no |
| Needs | something that receives a webhook and runs an agent | an API key, or a CLI with an API-key login | nothing | Claude Code with channels (research preview since 2026-03), a session left open, started with `--channels` |
| Terms | the receiver's own | **Claude**: must use an Anthropic **API key** (Commercial Terms). Consumer Terms forbid automated or non-human access except via an API key or where explicitly permitted, and subscription OAuth (Free/Pro/Max) is only for Claude Code and Claude.ai, not the Agent SDK or other products. So a 24/7 runner driving `claude -p` on a Pro/Max login is not allowed; Agent SDK with the user's API key is. **Antigravity**: has a headless mode (`agy -p "<prompt>"`, `--output-format json`, cached login or a Gemini API key); whether Google's terms allow an unattended 24/7 trigger on a consumer account is UNVERIFIED | none | interactive Claude Code session under the user's own plan; nothing runs unattended beyond the open session |
| Cost to build | done | high: process supervision, timeouts, concurrency, API spend caps, logs, secrets | low | medium; preview API may change |
| Risk | low | an unattended agent with send rights, paid per token | user forgets to ask | messages lost while no session is open |

**Recommendation.** Default for other users: **(3) pull mode**, with (1) documented for those who have an automation
tool, and (4) as an opt-in once channels leave preview. Add a `list_unread(since?)` read tool (new incoming messages in
non-blocked conversations since the agent last asked, tracked per MCP client label in a small `read_cursors` table).
(2) is not built in v1: it turns Zano-relay into an agent host with paid API spend and terms questions; revisit if
users ask. **The owner keeps (1) through Orca automations**, unchanged.

Sources checked 2026-12-10: Anthropic Consumer Terms (https://www.anthropic.com/legal/consumer-terms) and The
Register's report of the February 2026 clarification on subscription OAuth
(https://www.theregister.com/2026/02/20/anthropic_clarifies_ban_third_party_claude_access); Antigravity CLI headless
docs (https://antigravity.google/docs/cli/headless); Claude Code channels (https://code.claude.com/docs/en/channels).
Re-check the terms before shipping option (2) or (4).

Note for the owner's own machine: his workspace rules forbid one agent CLI driving another (`claude -p`, `agy -p`),
which is one more reason Zano-relay should not ship a runner that shells out to agent CLIs.

### 9. "Kết nối MCP": connecting Zano-relay to the user's agent apps

Owner decision 2026-12-10: the UI detects the agent apps on the machine, shows whether each already has Zano-relay and
for which instance, and adds, updates or removes the entry for the user.

#### 9.1 Known apps (survey of the owner's Mac on 2026-12-10, read-only)

| App | Where its MCP servers live | Writer Zano-relay uses | After a change | On this Mac |
|---|---|---|---|---|
| Claude Code | `$CLAUDE_CONFIG_DIR/.claude.json` or `~/.claude.json`, key `mcpServers` (user scope); project `.mcp.json` | the app's CLI: `claude mcp add-json <name> '<json>' --scope user`, `claude mcp remove <name> --scope user` (the 259 KB `.claude.json` is rewritten by every running session, so editing it directly races) | new sessions see it; open sessions need `/mcp` reconnect or a restart | installed (`~/.local/bin/claude`); no user-scope entries; Orca runs its sessions with its own `CLAUDE_CONFIG_DIR` profile |
| Claude Desktop | `~/Library/Application Support/Claude/claude_desktop_config.json`, `mcpServers` | file edit (§9.3) | quit and reopen the app | not installed |
| Codex CLI | `~/.codex/config.toml`, tables `[mcp_servers.<name>]` | the app's CLI `codex mcp add/remove` when present (UNVERIFIED flags, check at build); otherwise snippet only (no TOML rewrite, comments would be lost) | new session | not installed |
| Cursor | `~/.cursor/mcp.json`, `mcpServers` | file edit | toggle the server in Cursor settings or reload | not installed |
| Antigravity | `~/.gemini/config/mcp_config.json` (agy 1.5.x; the older `~/.gemini/antigravity/mcp_config.json` is a symlink to it here, and is used, resolved, only when the new file is absent), `mcpServers` | file edit | refresh in its MCP panel or restart (UNVERIFIED) | installed; file holds 7 entries named `*-orca-78b399`, written by Orca |
| Gemini CLI | `~/.gemini/settings.json`, `mcpServers` | the app's CLI `gemini mcp add/remove` when present, else file edit | new session | settings file present, CLI not on PATH |
| VS Code (Copilot agent) | `~/Library/Application Support/Code/User/mcp.json`, key `servers` (JSONC) | file edit with a comment-preserving JSONC editor | reload window | installed; file absent |
| Windsurf | `~/.codeium/windsurf/mcp_config.json`, `mcpServers` | file edit | refresh in its MCP panel | not installed |
| **Orca** | Orca's own tool registry (`orca bot tools add`, per bot); Orca also writes entries into other apps (the `-orca-78b399` names above) | **none**: the UI lists the bots (`orca bot list --json`, `GET /agent-apps/orca/bots`), the owner picks one (or types a name), and the UI shows the exact `orca bot tools add …` line with that bot and a "Copy" button | Orca's own flow | installed |
| Anything else | — | snippet only | — | — |

The paths and key names come from each app's public docs as of 2026-12 and the files present here; each app adapter
re-checks them at build time and the UI shows "không nhận ra định dạng" instead of guessing.

**Entries written by another manager are never touched.** An entry whose name carries Orca's suffix (`-orca-<id>`), or
that a file's own manager marks, is shown as "do Orca quản lý" with no buttons. Orca may rewrite those files; Zano-relay
does not fight it.

#### 9.2 What an entry looks like

- Name: `zano-relay` for the default instance, `zano-relay-<instance>` for a named one. An entry is recognised as ours
  by name **and** by its command pointing at Zano-relay's CLI; a same-named entry with another command is shown as a
  conflict and left alone, with the next step on the card ("Trùng tên với một server khác: đổi tên hoặc xoá mục đó
  trong <app> rồi chạy lại lệnh" / "… dán lại đoạn bên dưới"). The snippet response carries `entry_name`, so the page
  never re-derives the name.
- **stdio by default** (recommended, Q13): `command` = `npx`, `args` = [`-y`, `github:vinhmdev/zano-relay`,
  `--instance`, `<name>`, `mcp`], `--instance default` included: `mcp` resolves `--instance`, then
  `$ZANO_RELAY_INSTANCE`, then the default (`src/shared/config/instance_config.ts`), so an entry without the flag opens
  whatever instance the app's environment names (Code Reviewer, 072d2f6). Such an entry is `outdated`. An entry pinned
  to `github:vinhmdev/zano-relay#<ref>` with otherwise matching args is `current`, so the owner can pin a version.
  Amended 2026-12-10
  (Kết nối tab redesign): the former absolute Node and `dist/cli.js` paths were long and, when the page itself ran from
  npx, pointed into npx's cache (`~/.npm/_npx/<hash>/…`), which breaks when npx fetches again; the README already used
  the npx form. An app opened from the Dock gets launchd's short `PATH` unless it loads the login shell's environment
  itself; for those apps the JSON entry carries `env.PATH` = the folder of the Node running the page + `/usr/bin:/bin`
  (`npx` from nvm is a `#!/usr/bin/env node` script and needs both). VS Code resolves the shell environment when
  launched from the Dock (code.visualstudio.com/docs/supporting/faq, "Resolving shell environment fails"), so its entry
  has no `env`. For the apps that need it, an npx entry is `outdated` when `env.PATH` is missing or none of its folders
  holds an executable `npx`. Claude Desktop keeps it (modelcontextprotocol.io/docs/tools/debugging: servers inherit only a subset of
  the environment), Antigravity keeps it (discuss.ai.google.dev topic 138495, April 2026: MCP servers get
  `/usr/bin:/bin:/usr/sbin:/sbin` when the app is opened from the GUI; no official fix), and Cursor and Windsurf keep
  it because neither behaviour could be verified (closed source, no official statement). Terminal apps (Claude Code via
  `claude mcp add --scope user <name> -- npx …`, prefixed with `claude mcp remove --scope user <name> &&` when our
  entry already exists because `add` refuses a name in use; a same-named foreign entry (`conflict`) is never removed;
  Codex, Gemini CLI, Orca via `orca bot tools add '<npx …>' --bot <bot>`)
  inherit the shell's `PATH`. Cost: the first start needs the network to fetch and build (20 s on an empty cache here,
  over 4 minutes on QA's network, long enough for an app to give up), later starts take about 3 s and npx asks GitHub
  for the current commit, so the server follows the default branch. An older entry
  with absolute paths stays `current` while both paths exist, and is `outdated` when its `cli.js` lies in npx's cache.
  No token is written anywhere. So the Kết nối tab shows once, at the top, `npx -y github:vinhmdev/zano-relay --help`
  to run before connecting: it fills the same npx cache entry as the `mcp` launcher and exits 0 (checked on an empty
  scratch cache: 20 s, then the launcher answered `initialize` in 3 s).
- **HTTP** only on request (needed for `send_file` and `sync_from_phone`, which run in the daemon): `url` =
  `http://127.0.0.1:<http.port>/mcp`, header `Authorization: Bearer <http.token>`. Where the app supports environment
  references the snippet uses them; otherwise the token is written into that app's file, which the UI says plainly.
- Status per app and instance: `missing`, `current` (matches the template), `outdated` (other paths, args or port),
  `conflict` (same name, not ours), `managed_elsewhere`, `unreadable` (parse error, unknown format).

#### 9.3 How a write happens (plan → diff → apply)

1. `POST …/agent-apps/{app}/plans` with only `{instance, transport, action}` (`add`, `update`, `remove`, `restore`).
   The server builds the new content itself from the template; **the request can never carry a command, a path or
   file content**.
2. The server reads the target file, computes the new content (JSON: only our key changes, other entries and key order
   untouched; JSONC: edits through a comment-preserving editor; a file it cannot parse is refused), and returns a
   **unified diff with tokens masked** (`Bearer zr_…9f2c`), the file's SHA-256, the backup path it will use and the
   restart note. The plan lives 5 minutes, in memory.
3. The owner reads the diff and presses Apply. `POST …/plans/{plan_id}/apply` re-reads the file and refuses with 409 if
   its hash changed (the app wrote meanwhile). Then: back up to `<file>.zano-relay-<UTC timestamp>.bak` (mode 0600, last
   5 kept per file), write a temp file in the same folder with the original mode, `rename` over the original, re-read
   and re-parse it, and confirm our entry is as planned. For apps with a CLI writer, apply runs the CLI with an argument
   array (no shell) and then re-reads the file to verify.
4. Every apply and restore is appended to `~/.config/zano-relay/agent_connections.log` (0600, JSON lines: time, app,
   file, action, instance, transport, backup path, before and after hashes; never a token).

#### 9.4 Security of a local page that writes other apps' config files

An MCP entry is a command the agent app will run, so this screen is a code-execution path. Controls:

- Only fixed targets: each app adapter has hard-coded file paths under `$HOME` (plus `$CLAUDE_CONFIG_DIR` for Claude
  Code). No endpoint takes a path. Symlinked targets are resolved and refused if they leave `$HOME`.
- Only the fixed template: the command is always this Zano-relay's own Node and `cli.js`; the only inputs are an
  instance name that must exist (§2 rules) and `stdio` / `http`.
- Two steps with a diff, a hash check, and the Host, same-port Origin, `Sec-Fetch-Site` and JSON checks of §3. No MCP tool can
  reach any of this; agents cannot add themselves anywhere.
- Backups before every write, restore from the same screen, append-only log.
- Tokens: the HTTP token is never returned in full by any endpoint. `GET …/snippet` returns it masked, with
  `is_complete: false` and `full_snippet_command`, the terminal command that prints the whole snippet to stdout:
  `npx github:vinhmdev/zano-relay agent-app snippet <app> [--instance <n>] --transport http`. For an http snippet the page's button copies
  that command, not the masked text; a stdio snippet holds no secret and is copied as shown. (Until the 2026-12-10
  review a `POST …/snippet/copy` returned the full snippet for the clipboard; without the session token any local
  process could call it, so it was removed.)
- What it does not protect against: a program already running as the owner can edit these files itself; the screen
  adds no new power for such a program, it only makes the owner's own edits safer.

### 10. "Báo tin (ping)": where each instance sends its notifications

Owner decision 2026-12-10: per instance, a list of webhook targets with a Test button, the Orca URL treated as a
secret, and room for the later targets of §8.2.

- **Targets**: `orca`, `n8n`, `custom` (all three are the ADR-0004 webhook; the kind only changes the help text and the
  icon). Each has a label, the URL, the events it wants (`zalo.messages`, `zalo.session_lost`, and later
  `zalo.drafts_pending`), and on/off. Several targets per instance are allowed; each notification becomes one outbox
  row **per enabled target** (`webhook_deliveries.target_id`), so one failing receiver does not block the others.
- **The URL is a capability secret** (anyone with an Orca webhook URL can start a run). ADR-0004 keeps it out of the
  database, and this ADR keeps that rule: targets live in `<instance config dir>/webhook_targets.json` (0600, folder
  0700), written only by the UI or the CLI (`zano-relay ping-targets …`) with the same backup-and-rename write as §9.3,
  read by the daemon before each delivery batch (reload on mtime change), registered with
  `SecretRedactionService.registerSecretUrl`. The database stores only `target_id` on deliveries.
- **Write-only in the API**: after saving, no endpoint returns the URL again; lists show `https://<host>/…<last 4>`
  (`maskUrl` plus four characters so two targets on one host can be told apart). Changing it means pasting a new one.
  The page says where to get it: "Trên thẻ automation trong Orca, bấm Copy URL rồi dán vào đây"; the UI cannot fetch it.
- The scheme rule of ADR-0004 stays (https, or http to loopback only), checked on save; no redirects.
- **Test**: `POST …/ping-targets/{id}/test` sends one `zalo.test` event (`delivery_id` `zalo.test:<target>:<time>`,
  payload says it is a test, plus `instance` and `account_zalo_uid`) directly from the UI process with a 10 s timeout,
  outside the outbox, and shows the HTTP status and time. The page warns first that **a test to Orca starts a real bot
  run** (Q15).
- **Import**: a `notify.webhook_url` in `config.yaml` becomes target 1 (`custom`, all events) on the first start after
  the change, then the config key is ignored with a warning, like `send.allowlist`.
- **Later targets** shown as disabled cards with one line each, from §8.2: "Kênh Claude Code (channels)" and "Tự chạy
  agent bằng API key". Pull mode needs no card (it is the absence of a ping).

### 11. Login from the page

- Screen "Đăng nhập": session state (`CheckSessionUseCase`: `saved`, `no_session`, `fake`, `invalid`; `saved` was `logged_in` until QA f61147f
  finding 6, and is only the file, never whether Zalo accepts it), the account, the login
  streak (`login_unavailable_streak`), the open session incident (ADR-0004).
- `POST …/login` starts `LoginWithQrUseCase` in the UI process with an `onQr` that keeps the latest PNG in memory (and
  still writes `qr.png`, 0600). The page shows `GET …/login/qr` (PNG, `no-store`) and polls `GET …/login` every 2 s
  (`waiting_scan`, `scanned`, `succeeded`, `expired`, `failed`). The QR renews about every 100 s as today.
- Refused when a real session is saved and the status evidence does not say Zalo refused it, unless `force: true` (the
  same evidence as the status: the last login's verdict, the open incident and the daemon.log fallback, so the CLI
  `login` and the page agree with what status shows, QA F4 nit), which the page asks for with a warning: a new login can end
  the daemon's web session (UNVERIFIED, Zalo behaviour). After success, if the instance's launchd job is loaded, the
  page offers "Khởi động lại tiến trình nền" → `launchctl kickstart -k gui/<uid>/<label>` (the README's own fix step
  after a re-login), only when that job is this instance's own (§17). `LaunchdAdapter` is read-only today (`jobState`); this adds one write method, `kickstart`, used
  only by this button.
- **The session check wins over a past login result** (QA f61147f finding 1). `web` now runs until Ctrl+C, so Zalo can
  refuse the new session while the page is still open. Once the session check says refused after a login made in this
  page succeeded, `login.status` is `idle` again and the page shows "Cần đăng nhập lại" with "Đăng nhập lại bằng mã
  QR", never "Đăng nhập thành công". `can_restart_daemon` is false while the session is refused: a restarted daemon
  could not log in with it. `POST …/daemon/restart` follows the same rule: 409 `session_refused`, never a kickstart.
- One login at a time per instance: a `login.lock` file in the data dir, created with the same exclusive create as the
  instance marker, holding the pid; removed on exit, replaced when its pid is dead. The CLI `login` takes the same lock.
- **The previous session is kept** (phase A): before the new `session.json` is written, the old one is copied to
  `<data dir>/session-backup-<UTC time>.json` (0600), by the page and by the CLI `login` alike, and the page shows the
  backup's path. Restoring is a manual copy back while the daemon is stopped. **Superseded 2026-12-11 (owner
  decision): no backup is made any more.** The credentials Zalo sends during the login stay in memory and the new
  `session.json` is written (temp file + rename) only once the login succeeded, so a failed login leaves the old one
  as it was; `session_backup_file` is always null. See ADR-0008 §10.
- **How login coexists with the daemon (ADR-0002).** A QR login is plain HTTP to Zalo: it never opens a listener and
  never takes the listener lease, so it runs while the daemon holds the lease, exactly like `make login` beside a
  running daemon. The daemon keeps using the old session (in memory) until it restarts; that is why the page offers
  the restart right after a successful login. Zalo may end the old web session when the new login completes
  (UNVERIFIED); the daemon then sees a session incident (ADR-0004) and the restart is the fix in either case. Without a
  launchd job of its own (§17) the restart answers 409 `daemon_not_installed` and says how to install or start it.

### 12. Screens (v1)

1. **Header**: instance switcher (name, account name and uid, colour per instance), daemon state dot, pending drafts
   count.
2. **Tổng quan / Trạng thái**: daemon (launchd state, lease holder, heartbeat age), session, last sync, webhook
   (pending/failed deliveries, open incident), send ceiling, dry run, MCP send switch, pending drafts count.
3. **Đăng nhập** (§11).
4. **Đồng bộ** (§5): Sync now (scope all / contacts / groups), last runs, pull from phone (with the "tap confirm on the
   phone" step), coverage.
5. **Quyền gửi**: the MCP send switch (big, with a confirm when turning on), defaults for 1-1 and groups, the
   conversation list (search, filter by type and mode, recent first) with a mode selector per row, and for groups the
   trigger selector. Read-only box: ceiling, dry run, limits, upload dirs, and which config line changes them. A
   history tab shows `send_policy_changes`.
6. **Nhật ký gửi**: `send_attempts` (time, conversation, action, origin, status, reason, draft link), filters.
7. **Nháp** (§7.5): open drafts with context and Send / Edit and send / Discard; closed drafts with their outcome.
8. **Kết nối MCP** (§9): one card per detected app with its status per instance, Add / Update / Remove (diff before
   writing), Restore from backup, restart note, and a snippet with Copy for unknown apps and for Orca.
9. **Báo tin** (§10): per instance, the webhook targets (masked URL, events, on/off, last test result, Test), and
   disabled cards for the later targets.

### 13. Local HTTP API

The contract is [`contracts/config_ui_api.openapi.yaml`](../../contracts/config_ui_api.openapi.yaml) (OpenAPI 3.1): the
single source for the server's validators and the page's generated types. Summary:

| Method and path (`/api/v1`) | Purpose |
|---|---|
| `POST /shutdown` | stop the `web` process (Tắt trang); amended 2026-12-10, replaces `POST /session` |
| `GET /instances` | every instance with state and pending drafts count |
| `GET /instances/{i}/status` | health (§12.2) |
| `GET, POST /instances/{i}/login`, `GET /instances/{i}/login/qr`, `POST /instances/{i}/daemon/restart` | login (§11) |
| `GET /instances/{i}/sync`, `POST /instances/{i}/sync-runs`, `GET /instances/{i}/sync-runs/{id}` | sync now |
| `POST /instances/{i}/phone-sync-requests`, `GET /instances/{i}/phone-sync-requests/{id}` | phone sync |
| `GET, PUT /instances/{i}/send-settings` | MCP send switch and defaults; ceiling and limits read-only |
| `GET /instances/{i}/conversations`, `PUT, DELETE /instances/{i}/conversations/{conversation_id}/policy` | per-conversation mode and trigger (DELETE = back to the default) |
| `GET /instances/{i}/policy-changes` | history |
| `GET /instances/{i}/send-attempts` | send log |
| `GET /instances/{i}/drafts`, `GET …/drafts/{id}`, `POST …/drafts/{id}/send`, `POST …/drafts/{id}/discard` | drafts screen (§7.5) |
| `GET /agent-apps`, `POST /agent-apps/{app}/plans`, `POST /agent-apps/{app}/plans/{plan_id}/apply`, `GET /agent-apps/{app}/backups`, `GET /agent-apps/{app}/snippet` (masked; the full snippet only from the terminal command, §9) | Kết nối MCP (§9); machine-level, entries name their instance |
| `GET, POST /instances/{i}/ping-targets`, `PUT, DELETE /instances/{i}/ping-targets/{id}`, `POST /instances/{i}/ping-targets/{id}/test` | Báo tin (§10) |

- Every mutable resource carries an integer `version`; writes send it and get **409** on a mismatch (two tabs, or an
  agent editing a draft). Policy writes and draft state changes run in `BEGIN IMMEDIATE`.
- Errors: `{ "error": { "code": "...", "message": "<Vietnamese, for the owner>" } }`; codes are stable
  (`forbidden_host`, `forbidden_origin`, `instance_unavailable`, `version_conflict`, `busy`, `refused`, …).
- Long work (sync, phone sync, login) answers **202** with a resource to poll; no WebSocket or SSE in v1 (fewer moving
  parts; polling every 2 s on localhost is free).

### 14. Data model (one migration, `0006_send_policy_and_drafts.sql`, number shifts with the rename ADR)

| Table (owner feature) | Columns (main) | Notes |
|---|---|---|
| `send_settings` (`messaging/outbound`) | `account_id` PK, `is_mcp_send_enabled` 0/1, `default_user_mode`, `default_group_mode`, `default_group_trigger`, `allowlist_import_hash`, `allowlist_imported_at`, `version`, `updated_at`, `updated_by` (`import`, `owner_ui`, `cli`) | one row per account; created by the import |
| `conversation_policies` (`messaging/outbound`) | `id`, `account_id`, `thread_type`, `zalo_thread_id`, `mode` (`auto_send`, `draft_only`, `blocked`), `group_trigger` (NULL for 1-1; `mention_only`, `needs_answer`), `version`, `updated_at`, `updated_by` | `UNIQUE (account_id, thread_type, zalo_thread_id)`; CHECK trigger NULL for `user` |
| `send_policy_changes` (`messaging/outbound`) | `id`, `account_id`, `subject` (`send_settings`, `conversation_policy`), `thread_type`, `zalo_thread_id`, `before_json`, `after_json`, `changed_by`, `changed_at` | append-only audit of every permission change |
| `drafts` (new `messaging/drafts`) | `id`, `account_id`, `conversation_id` (SET NULL), `thread_type`, `zalo_thread_id`, `target_label`, `status` (`pending`, `approved`, `sending`, `sent`, `failed`, `discarded`, `expired`), `text`, `original_text`, `mentions_json`, `quote_message_id`, `in_response_to_message_id`, `trigger_kind` (`direct`, `mention`, `needs_answer`), `reason`, `created_via` (`create_draft`, `send_message`), `client_label`, `version`, `created_at`, `updated_at`, `expires_at`, `short_code`, `cloud_notice_status` (`none`, `sent`, `digest`, `failed`), `cloud_msg_id`, `cloud_cli_msg_id`, `cloud_reply_msg_id`, `send_after`, `decided_at`, `decided_via` (`owner_ui`, `owner_zalo`, `mcp`, `auto`, `expiry`), `discard_reason` (`owner`, `agent`, `owner_replied`, `blocked`, `replaced`), `send_attempt_id`, `newest_message_id_at_create` | `ix_drafts_account_status_created`; partial unique `(account_id, short_code)` while open; index on `cloud_msg_id` and `cloud_cli_msg_id` for reply matching; `original_text` vs `text` is what the owner changed (material for item 122) |
| `phone_sync_requests` (new `sync/phone_sync_requests`) | `id`, `account_id`, `since_ms`, `status` (`queued`, `running`, `done`, `error`, `cancelled`), `requested_by`, `requested_at`, `started_at`, `finished_at`, `result_json`, `reason` | at most one `queued`/`running` per account (partial unique index) |
| `send_attempts` (rebuilt) | + `origin` (`mcp`, `owner_ui`, `owner_zalo`, `system`, default `mcp`), + `draft_id` (SET NULL), status + `drafted` | rebuild as in 0003 |
| `read_cursors` (`messaging/messages`) | `client_label` PK with `account_id`, `last_message_id`, `updated_at` | for `list_unread` (§8.2); one row per MCP client label |
| `conversation_policies` + `is_hidden_from_mcp` | 0/1, default 0 | only if the owner says yes to Q9 |
| `webhook_deliveries` + `target_id` | TEXT, the id in `webhook_targets.json` (NULL for rows queued before the change, delivered to target 1) | one row per notification and enabled target (§10) |

Not in the database, on purpose: `<instance config dir>/webhook_targets.json` (0600; id, kind, label, URL, events,
`is_enabled`, last test) because the URL is a secret (ADR-0004), and `~/.config/zano-relay/agent_connections.log`
(0600, JSON lines) because app connections belong to the machine, not to one instance.

`drafts` reads `conversations` and `messages` only through their features' public surfaces; the "newer messages since"
count is a `MessageRepository` method (no new cross-owner SQL, so no new KV-05 row).

### 15. Frontend stack and packaging

- **Preact 10 + `@preact/signals`, TypeScript, built with Vite** into `dist/ui/` (static `index.html`, one JS and one
  CSS file with hashed names). Plain CSS with a few design tokens, no CSS framework, no component library. All of them
  are **devDependencies**: the published package gains static files only, no runtime dependency.
- **Size budget**: ≤ 60 KB gzip for JS + CSS, checked by a new `scripts/ui_size_check_script.ts` in CI. Preact plus
  signals is about 6 KB gzip; the rest is our screens.
- Source in a second unit, **`apps/config_ui/`** (`src/bootstrap/app_module.tsx`, `src/domains/<domain>/<feature>/
  interface/<noun>_screen.tsx`, `…/adapters/<noun>_api_adapter.ts`, `src/generated/` from the contract via
  `openapi-typescript`). The server side stays in `src/`: `src/bootstrap/ui_module.ts` (HTTP server, auth, static
  files, route table) and one `interface/<noun>_http_handler.ts` per feature, mirroring `<noun>_tool_handler.ts`.
  This ADR ratifies `apps/config_ui/` as a second unit root next to `src/`, the `_screen` and `_api_adapter` roles for
  `apps/config_ui/`, and `contracts/` as a top-level bucket; `scripts/structure_check_script.ts` and the
  dependency-cruiser rules must learn them (browser code may import nothing from `src/`).
- `npm run build` builds both; `package.json#files` already ships `dist`. The server finds assets relative to
  `dist/cli.js`, so `npm link`, a global install and (after publishing) `npx` all work. Publishing to npm and the bin
  name `zano-relay` belong to the rename work, not here.
- Alternatives: **React** (≈45 KB gzip runtime alone; nothing here needs it), **htmx + server-rendered HTML** (tiny,
  but needs a server-side templating layer and splits each screen across server and client), **Lit** (fine size,
  less familiar to the team), **no framework** (state for polling, forms and versions by hand grows quickly). Claude
  Frontend Developer may challenge this choice before the build starts.

### 16. Room for remote access later (not built)

Binding stays `127.0.0.1`. When remote comes, the expected shape is `tailscale serve` in front (TLS, tailnet identity
headers), `ui.port` in the config, an allowed-hosts list replacing the fixed `Host` check, and a persistent pairing
(passkey or a device code), because loopback and same-origin checks protect nothing once the page is reachable from
another device. The request check is one function in `ui_module.ts` so it can be swapped. Remote also weakens the drafts screen's "a human on this Mac" argument;
revisit §7.6 then.

### 17. Which launchd job is this instance's (QA F1, 2026-12-10)

**Problem.** Labels are fixed (`local.zano-relay.daemon`, `local.zano-relay.<n>`) and launchd's `gui/<uid>` domain is
per macOS user, not per `HOME` or checkout. Overview, `GET /instances`, `GET /status`, `POST …/daemon/restart`, CLI
`instance status`, `instances` and `make status` all ran `launchctl print gui/<uid>/<label>`, so a temp `HOME`, a
`--data-dir` scratch run or another worktree saw the owner's live daemon as its own, and the restart button could
`kickstart -k` it.

**Rule.** A loaded job is this instance's only when **its program arguments and environment resolve to this instance's
config file and data dir**. `LaunchdJobConfig.isJobFor` (`src/shared/config/launchd_job_config.ts`) reads what
`launchctl print` shows (`arguments`, `environment`, `working directory`), takes `--instance`, `--config` and
`--data-dir` from the arguments and `ZANO_RELAY_INSTANCE`, `ZANO_RELAY_CONFIG`, `ZANO_RELAY_DATA_DIR` and `HOME` from
the job's environment, and resolves them with the CLI's own resolver (`AppConfig.configPath` / `loadAppConfig`)
against the job's home: its `HOME` variable if the plist sets one, else the user's home from the password database
(`os.userInfo().homedir`), which is what launchd gives a LaunchAgent. Both paths are compared after `realpath`; a
file or folder that does not exist yet is resolved through its deepest existing folder, so `/tmp/x` and `/private/tmp/x`
match before `config.yaml` is written (QA f61147f finding 5). A job
that does not match is reported as **not installed for this instance** (`daemon.state: not_installed`,
`is_label_used_elsewhere: true`; CLI "chưa cài cho instance này (nhãn này đang được một bản cài khác dùng …)"); its pid
and state are never shown, and the restart answers 409 `daemon_not_installed` without calling `kickstart`. Neither the
page, the CLI nor the 409 offer `make daemon-install` as the fix there: that target boots out whatever job holds the
label, so they say how to check it (`launchctl print gui/<uid>/<label>`) and warn that daemon-install would replace it
(QA 51b7e43).

**Unknown (review 2026-12-10).** When the arguments cannot be read, whose job it is is **unknown**, which is neither
"ours" nor "another config": `daemon.state: unknown`, `is_job_unreadable: true`, pid null; CLI "không rõ (không đọc
được nhãn … chạy config nào: launchctl print lỗi hoặc thiếu tham số; xem: launchctl print …)"; the restart answers 409 `daemon_unknown`
without calling `kickstart` (fail closed: a wrong "unknown" is a nuisance, a wrong kickstart stops the owner's live
listener). Unknown is: `launchctl print` failing with anything but exit 113 ("Could not find service", the only
answer that means not installed; a timeout or exit 5 is unknown, QA 51b7e43), no `arguments` block, no zano-relay entry
in it, a value-taking option with nothing after it, a short option the check does not know, or an invalid instance name.

**What the check reads** (`flagsOf`, the same way commander reads the CLI's options). The entry is the first argument
whose base name is `cli.js`, `cli.ts` or `zano-relay` (`node <repo>/dist/cli.js` as in the plist templates, node
options before it, the `zano-relay` bin, `npx github:…/zano-relay`); only the arguments after it are read. Recognised:
`--instance`, `--config`, `--data-dir` as `--x v` or `--x=v`; `-d v`, `-dv`; clusters of the global short options
`-v`, `-h` and one trailing `-d` (`-vd v`, `-vdv`); before or after the command name; `--` ends the options. Other long
options (the daemon's `--launchd`, `--http`, `--port n`) and positional arguments are skipped.

**Why this signal.** It is the only one that names what the daemon will actually read. The plist path and the log path
(`stdout path`) only say which `HOME` installed it; they miss a `--data-dir` or `$ZANO_RELAY_DATA_DIR` run on the real
`HOME` (same plist, different database). The checkout (`dist/cli.js` in the arguments, `working directory`) is not part
of an instance's identity: another worktree run on the real `HOME` and config reads and writes the same session and
database, so the job **is** its daemon and restarting it after a login there is correct. Matching on the checkout
would also break `make web` from a dev worktree for the owner.

Tests use a fake `launchctl` (the adapter's runner seam, or a stub on `PATH` in the smoke) and never call the real one:
a temp `HOME` and a named instance never see the live label's state and never kickstart it.

## What Zano-relay cannot protect against

An agent with shell access as the owner's macOS user can edit `config.yaml`, the database or, while `web` runs, call
its HTTP API (it needs no secret since §3 was amended, only an `Origin` header, which a local program can set). The policy protects against agents that act through MCP tools (including prompt
injection carried by Zalo messages), not against code running as the owner. Say this in the README next to the
modes.

## Phase A, as built (2026-12-10)

Server side only; the page (`apps/config_ui/`) is built separately and merged from its own branch.

- `zano-relay web [--instance <n>] [--port <p>] [--no-open]` (ADR-0006), `make web [NAME=] [PORT=] [ARGS=--no-open]`:
  the plain URL `http://127.0.0.1:8760/` (§1, §3 as amended); `ui link` and `make ui-link` were removed and `ui` /
  `make ui` renamed `web` / `make web` on 2026-12-10.
  `src/bootstrap/ui_module.ts` is the composition root; per-feature routes live in
  `identity/session/interface/login_http_handler.ts`, `sync/account_sync/interface/sync_http_handler.ts`,
  `sync/phone_sync_requests/interface/phone_sync_request_http_handler.ts` and
  `notification/webhook/interface/ping_target_http_handler.ts`; the route and error types are in `src/shared/ui/`.
- Endpoints built: `POST /shutdown` (2026-12-10; `POST /session` and `POST /control/v1/links` removed), `GET /instances`, `GET /instances/{i}/status`, `GET, POST /instances/{i}/login`,
  `GET /instances/{i}/login/qr`, `POST /instances/{i}/daemon/restart`, `GET /instances/{i}/sync`,
  `POST /instances/{i}/sync-runs`, `GET /instances/{i}/sync-runs/{id}`, `POST /instances/{i}/phone-sync-requests`,
  `GET /instances/{i}/phone-sync-requests/{id}`, `GET /agent-apps`, `GET /agent-apps/{app}/snippet` (masked;
  `POST …/snippet/copy` removed 2026-12-10, the CLI `agent-app snippet` prints the full one),
  `GET /instances/{i}/ping-targets` (read-only). Not built yet: send settings, conversation policies, policy changes, send attempts, drafts,
  agent-app plans/apply/backups, ping-target writes and tests.
- Until §4 is built, the status's `send` block is derived from `config.yaml` (`source: "config"`, `version: 0`,
  `is_mcp_send_enabled` = `send.enabled`). `pending_draft_count` was 0 and `is_draft_feature_ready` false until the
  drafts were built (see "Drafts, as built").
- Ping targets are the single `notify.webhook_url` of the config, shown as target `config`, read-only.
- Agent-app detection (then `src/bootstrap/agent_app_module.ts`, now the feature `integration/agent_apps`) reads each app's config file and compares entries with the
  template; it never writes. It sits in bootstrap because it is machine-level and reads every instance's config, like
  `instance_module.ts` (KV-07); it moves to a feature when phase B adds the writes, diff and backups.
- Migration `0007_phone_sync_requests.sql` (the number follows 0006, the listener incident) adds the queue of §5 with
  `run_by` (`daemon` or `ui`) and `pid`; the send-policy and draft tables keep their own later migration.
- The server finds the page in `dist/ui` next to `dist/cli.js`; when it has not been built, `/` shows a placeholder
  that says so. `npm run build` runs `ui:build` (Vite in `apps/config_ui`, its own `package.json`) after `tsc`;
  `make install` also runs `ui:install`, and `make check` runs `ui:check` (contract types, import rules, typecheck,
  Vitest, build, bundle gate);
  `npm run ui:size` / `make ui-size` checks the 60 KB budget.
- Known limits of phase A (code review 2026-12-10, accepted, not fixed):
  - A phone sync request reads the listener lease outside the transaction that inserts the request, so the daemon can
    start or stop in between. Worst case: a request queued for a daemon that just stopped (closed as `error` after
    60 s), or a refusal just as the daemon starts. A stale answer, not lost or doubled work.
  - A QR login replaces `session.json` before the new client is built (as the CLI `login` does); if that build fails,
    the previous session survives only in its `session-backup-*.json`. Fixed 2026-12-11: `session.json` is now
    written only after the login succeeded, and no backup is made (ADR-0008 §10).

## Drafts, as built (2026-12-11)

Built for release 0.1.1 on the owner's request of 2026-12-11 ("Build Zano-relay drafts"): the parts of §6, §7.1, §7.5,
§12 and §14 that need no answer from "Open questions".

- **Deviation from §6 step 1, by the owner's brief**: "an owner-approved draft is sent by the owner action even if the
  agent send switch is off, but still obeys rate limits". The send switch is `send.enabled`, re-read on every write
  ([ADR-0010](ADR-0010-send-switch-on-page-and-cli.md)). It no longer refuses every origin: an owner origin (`owner_ui`,
  later `owner_zalo`) skips both of its checks (before the target and after the pacer) and the allowlist; rate limits,
  dry run, the account check and pacing apply to every origin. Draft tools are registered whatever the switch says. A
  future check of the switch must skip owner origins too; `send_draft_usecase_test.ts` ("the owner's send goes out with
  sending OFF") fails otherwise.
- Feature `messaging/drafts`, table `drafts` (migration `0011_drafts.sql`, columns of §14 including the ones the
  "Cloud của tôi" flow will use). Deferred: `newest_message_id_at_create` (the newer-message count is measured from
  `created_at`), and the `drafted` status of `send_attempts` (a draft is not an attempt; `send_attempts` gains plain
  columns `origin` (`mcp` default, `owner_ui`, `owner_zalo`, `system`) and `draft_id`, without a rebuild).
- MCP tools `create_draft`, `list_drafts`, `edit_draft`, `discard_draft` (**superseded 2026-12-14**: only `list_drafts`
  remains; drafts come from `send_message`, see "Send modes, as built"); `mcp --read-only` keeps `list_drafts` only. No
  tool sends or approves a draft. `create_draft` and `edit_draft` run the send's own mention and quote checks
  (`CheckTextMessageUseCase` in `messaging/outbound`), so the owner is never handed a draft Zalo would refuse.
  `client_label` is the MCP client's name, known over stdio only (the HTTP server is stateless and sees no
  `initialize` on a tool call).
- `get_policy` is not built: no MCP tool reads the send switch (ADR-0010), and until per-conversation modes exist the
  rest of the policy is the allowlist, which `get_sync_status` already reports.
- Config page: `GET /instances/{i}/drafts` (`view` `open` / `closed`), `GET …/drafts/{id}` (up to 15 messages before the
  anchor and the 5 right after it), `POST …/drafts/{id}/send` (`version`, `text`, `confirm_stale`),
  `POST …/drafts/{id}/discard`; the **Nháp** tab and the overview card (`is_draft_feature_ready: true`,
  `pending_draft_count` counts waiting drafts).
- A send claims the draft (`pending` → `sending` in `BEGIN IMMEDIATE`), so two clicks send once; `refused` and `dry_run`
  return it to `pending`, `failed` is final (the message may have arrived). A draft still `sending` 10 minutes after the
  claim was left by a process that died mid-send: it reads as `failed`, and the next `create_draft` records it.
- Not built yet, with their extension points: per-conversation Allow / Draft / Block modes (`CreateDraftUseCase`'s
  target check is where `blocked` refuses; `trigger_kind` and `discard_reason` `blocked` / `owner_replied` /
  `replaced` are stored but unused), and review in "Cloud của tôi" (`short_code`, `cloud_*`, `decided_via`
  `owner_zalo`; `send_after` stayed unused, see "Cloud review, as built"). Media drafts are out of scope.

## Cloud review, as built (2026-12-12, landed 2026-12-14)

Built for release 0.1.1 on the owner's brief of 2026-12-12 ("Build Zano-relay draft review in Zalo Cloud của tôi"),
then changed after spike S1 and the owner's decision the same day ("tôi nghĩ 2 lệnh là đủ dùng rồi"), and landed after
send modes, under the routing rule of 2026-12-14 (every draft is an agent's `send_message` into Chỉ nháp). It replaces the
reply rules of §7.3: **no grace period, no custom text, no short code in replies, no recall or edit**. Owner decisions
kept from the brief: text-only drafts, a draft sent from Cloud counts against the live limits (2/min, 5/h), and it is
sent even with the agents' send switch off.

### Spike S1 (2026-12-12, the owner's account, approved step by step)

- A send to the account's own uid is refused by Zalo (`ZaloApiError` code 114, "Tham số không hợp lệ"); nothing went
  out. "Cloud của tôi" is **not** the own-uid thread: it is a 1-1 thread with a Zalo-owned account (`zCloud`, mini
  profile type ZOA), with a thread id of its own. The owner's notes there are stored with `is_self`, source `listen`.
- One fixed text sent there (`--cloud-thread`, after a read-only check) arrived; the owner's replies to it ("ok", and two
  more) were stored by the listener with `quote_msg_id` = the notice's msgId and `quote_cli_msg_id` = its cliMsgId.
- "Cloud của tôi" offers **no recall and no edit** on the phone: no undo or edit event came.

### As built

- **Switch**: `cloud_review.enabled` in `config.yaml` (default `false`), re-read by the daemon every round (3 s) like
  `send.enabled` (ADR-0010). The **Nháp** tab has the switch (`GET` / `PUT /instances/{i}/cloud-review`; turning on asks
  on the card first). Off or an unreadable config: nothing runs and every Cloud message that arrives meanwhile is
  skipped, so turning it on never replays old replies. With `cloud_review.enabled: true` and `send.dry_run: true` (as
  the daemon started, or as the file says now): linking "Cloud của tôi" (`LinkCloudThreadUseCase`, which sends nothing)
  still runs and can be confirmed on the page, while nothing is posted and every Cloud reply arriving meanwhile is skipped.
- **Linking "Cloud của tôi"** (`LinkCloudThreadUseCase`, tables `cloud_threads` and `cloud_review_state`, migration
  `0013_cloud_review.sql`): its thread id is learnt from the owner, never hardcoded. While the switch is on and nothing
  is linked, a 4-character code is open (short-code alphabet, at least one digit) and the Nháp card shows the line to
  type, such as "Zano K7M4". The daemon reads the account's own live notes stored after the code was opened and links
  the 1-1 thread whose note folds to that line (case, diacritics and trailing punctuation ignored), unless it is the
  own uid, anyone else ever wrote in that thread (then it logs a warning and waits), the note was sent more than 2
  minutes before the code opened (Zalo's clock against this Mac's), or Zano-relay sent that text itself (its msgId is in
  `send_attempts`, so an agent's send of the line never links). A person whose messages were never stored here cannot
  be told apart from Cloud that way (QA round 3, blocker), so the link waits for the owner: the card names the thread
  the line was typed in ("chưa rõ tên" when none is known, never its id; a chat with a non-friend whose messages were
  never stored has none, like Cloud itself may) and the line typed there, and asks the owner to find that line in his
  "Cloud của tôi" on the phone before he confirms (a Zalo profile-type check of the peer, zCloud being a Zalo-owned
  account, is not used: unverified on a real account);
  only `POST /instances/{i}/cloud-review/link/confirm` (`cloud_threads.confirmed_at`; the body names the `linked_at`
  the page showed, so a stale tab cannot confirm another link) lets anything be posted or read there, and the default
  `isLinkedCloudThread` refuses `system` posts to a thread not confirmed; every other origin is refused there, confirmed
  or not. A new link needs a new
  confirmation. The page then names the linked thread ("Đã nối với hội thoại «…»"), also while the switch is off, and
  offers **Bỏ nối** (`DELETE /instances/{i}/cloud-review/link`): the link
  and the open code are forgotten, pending drafts lose their notices (each gets a new one in the thread linked next), and
  a new code opens while the switch is on. If a message from anyone else is stored in the linked thread after the link
  (it may be a person's chat linked by mistake: a new chat, or a person whose messages were never synced), the daemon
  stops posting and reading there (logged once) and the card says so in red until the owner unlinks. The linked thread
  is hidden from every MCP read tool, like "Ẩn khỏi agent": `get_contact`, `list_contacts` and the sender filter do not
  know the account behind it, and it sends no webhook ping.
- **Who writes where** (`ExecuteOutboundActionUseCase`): `OutboundDeps.isLinkedCloudThread` defaults to the link in
  `cloud_threads` (tests may pass their own). Only origin `system` (notices, digests, answers) writes to the linked
  Cloud thread, and `system` writes nowhere else (the send-modes gate); `cloudRefusal` refuses every other origin there,
  so MCP tools and the page cannot send, react, recall or mark read in it, and refuses the own-uid thread for every
  origin (Zalo refuses it anyway). These checks run before the mode, so an agent's send to either thread is refused,
  never turned into a draft; `CreateDraftUseCase` refuses both threads too. A `system` post that waited its turn in the
  pacer checks the link again before it goes, so one queued before **Bỏ nối** (or a new link) never reaches the old
  thread.
- **Notices**: one per pending draft that has none yet, whatever made it, so every `send_message` the mode turned into
  a draft gets one (code, target, the message it answers, the draft, the agent's reason when the row has one (a
  diverted `send_message` has none), the messages from the other side since the draft, and the line `Trả lời tin này: "ok" để gửi · "huỷ" để bỏ. Muốn sửa thì sửa trên
  trang Nháp.`). Every line of the draft starts with `│ ` in the notice, so text an agent wrote can never pass for one of
  Zano-relay's own lines (the mark is not sent). `system` posts are outside the live limits; notices and digests (not
  Zano-relay's answers, which follow the owner's own replies) have their own cap: 5 per 10 minutes and 20 per hour,
  counted from `cloud_notice_posts` (migration 0014: one row per notice or digest that went out or failed (it may have
  arrived), kept 24 h, so a notice posted again for the same draft counts too; a post refused because the link changed
  while it waited does not count, and its drafts keep no notice);
  above it, the waiting drafts go in one **digest**, at most one every 10 minutes. A digest only informs: it points to
  the page, and a reply to it is answered "tin gom chỉ để báo". A notice Zalo does not take is `failed` and is tried
  again after 10 minutes while the draft is pending; the page says "Chưa gửi được vào Cloud".
- **Two commands** (`CloudReplyService.command`), only as a reply (quote) to the draft's **current** notice:
  - `ok` sends the draft as that notice shows it: `SendDraftUseCase.executeFromCloud` claims `pending` → `sending` by
    version, with `decided_via = owner_zalo` and the reply's msgId in `cloud_reply_msg_id`, and sends with origin
    `owner_zalo` (the send switch and the mode's agent rules skipped, never Chặn; limits, dry run, account check and
    pacing apply). Then an answer:
    sent, refused (back to `pending`), dry run (back to `pending`) or failed.
  - `huỷ`, `huy`, `bỏ`, `bo` discard it (`discard_reason = owner`, `decided_via = owner_zalo`).
  - Case, diacritics and a trailing "." or "!" are ignored ("OK!", "Bỏ."). Anything else ("oke", "gửi đi", a question
    such as "ok?", a new sentence) sends nothing and gets one hint naming the two commands; editing is done on the Nháp page.
- **"ok" never sends what the owner did not see**: a draft's text changes only when the owner sends an edited version
  from the page (agents cannot edit since 2026-12-14), and that send forgets the notice, so if it is refused or a dry
  run the draft gets a new notice and an "ok" to the old one sends nothing; a reply to an older notice, or to one of
  Zano-relay's answers, gets the current notice again; any message stored in the conversation after the notice was
  written (`drafts.cloud_notice_seen_message_id`: the conversation's newest row id, read before the text, so one stored
  while the notice waited for the pacer counts; by row order only, so history caught up late counts even when its time
  is before the draft; from anyone: the other side, the owner's own reply typed within the 10 s before his own-reply
  rule closes the draft, another draft sent there, so two drafts for one question never both go out on an "ok" each)
  gets the notice again with that message in it. A notice lists what came after the draft was written: messages sent
  or stored since then (history caught up late carries an earlier time), from the other side ("có N tin mới") and from
  the account ("đã có N tin gửi đi từ tài khoản này"); "stored since" counts only the listener, its catch-up and our own
  sends, so old history a phone or Cloud sync stores later is not "new"; an "ok" read more than 2 minutes after it was stored, or one
  from the listener's catch-up stored more than 2 minutes after it was typed (the daemon was down), sends nothing and
  says so (a live "ok" is never judged by Zalo's clock, which may differ from the Mac's); a draft no longer pending gets "đã gửi /
  đã bỏ … lúc HH:MM". A command typed without a quote gets "giữ tin nháp, chọn Trả lời…" while a notice went out in
  the last 30 minutes; other notes, and replies to the owner's own notes, are left alone.
- **Reading replies**: `cloud_review_state.last_message_id` is the last Cloud message looked at; until the owner confirms
  the link on the page every round skips what is there, so reading starts at the confirmation (a reply typed between
  the link note and the confirmation is not read). Replies and notices wait (they are not skipped) while the listener
  is down and for 20 s after it gets its cipher key: its catch-up of what it missed comes in one batch per thread type, so an "ok" in the 1-1 batch
  is not read before the group batch that may hold a new message in the draft's group. Only messages from the account, from live sources (`listen`, its catch-up, cloud
  history; never phone sync or our own sends) count. Zano-relay's own posts are told apart by
  `send_attempts.result_msg_id` and by their first words ("Nháp <mã>" or "Zano-relay:"). A quote is matched to a
  notice through the stored Cloud message (by msgId or cliMsgId), so a quote that carries only the cliMsgId works.
- **Owner replied himself** (§7.4): a message from the account in the target conversation after the draft, not one
  Zano-relay sent (phone sync counts too: it only discards), at least 10 s old, discards the conversation's pending drafts with reason `owner_replied`, `decided_via
  auto`, no Cloud post. This runs every round whatever the switch says.
- **Unused columns**: status `approved`, `send_after` and `cloud_cli_msg_id` (migration 0011) are never set; the
  contract keeps them for compatibility.
- **Answers are uncapped**: each owner reply gets at most one answer, so they follow his own pace.
- **Discard on block** (§7.4): setting a conversation to Chặn discards its waiting drafts (send modes,
  `discard_reason` `blocked`); a Cloud reply to such a draft is answered "đã đóng vì hội thoại bị chặn".

## Send modes, as built (2026-12-12)

Built for release 0.1.1 on the owner's request of 2026-12-12 ("Build Zano-relay per-conversation send modes"), with the
parts of §4, §6, §8.1, §12 item 5 and §14 that concern modes.

**The owner's answers (2026-12-12, relayed by Claude Project Manager; all recommendations approved):**

| Question | Answer |
|---|---|
| Q3 | An owner-approved draft is sent even when the send switch (`send.enabled`) is off (already built with drafts) |
| Q4 | Default for conversations not set: 1-1 `draft_only`; groups `draft_only` with trigger `mention_only` (agents are pinged only when the owner is tagged) |
| Q5 | `@All` does not count as tagging the owner |
| Q6 | Drafts are text only |
| Q7 | In a group, `needs_answer` without a tag of the owner only drafts |
| Q8 | Limits stay 2 messages a minute and 5 an hour; approved drafts count |
| Q9 | Chặn = no ping and no write for agents, who can still read. A separate per-conversation switch **Ẩn khỏi agent** (`is_hidden_from_mcp`) hides the conversation from every MCP read tool, search and export |
| Q10 | Cloud reply grace 10 s (superseded on 2026-12-12 by the two commands, no grace: see "Cloud review, as built") |

**Routing rule (owner, 2026-12-14, "Đúng, làm theo"; replaces the refusal built on 2026-12-12):**

1. Agents read and send through MCP as usual; they need not know about drafts or modes.
2. Zano-relay routes every agent write by the target conversation's mode: Cho phép sends within the limits; Chỉ nháp
   saves a text `send_message` as a draft (`created_via` `send_message`, same text, mentions and quote) and returns
   success (`status: "drafted"`, `draft_id`, `expires_at`, a plain Vietnamese note); other writes into Chỉ nháp
   (image, file, reaction, recall, mark read) are refused, because drafts are text only; Chặn refuses. Group triggers
   stay; a `needs_answer` reply to a message without a tag of the owner becomes a draft the same way.
3. Modes and the send switch are set only by the owner, on the page or the CLI; no MCP tool reads or changes them.
4. "ok" and "huỷ" in "Cloud của tôi" are handled by Zano-relay code, with no LLM (the "Cloud của tôi" work).
5. MCP drops `create_draft`, `edit_draft` and `discard_draft`; `list_drafts` stays (read-only, also with `--read-only`).

**What was built:**

- Feature `messaging/send_policies` (models, rule service, repositories, use cases, CLI `policy`, HTTP handler);
  migration `0012_send_policies.sql` with `send_policy_defaults`, `conversation_policies` (mode and trigger nullable:
  NULL follows the account default; `is_hidden_from_mcp`) and the append-only `send_policy_changes`. Every change is
  versioned (stale `version` → 409) and recorded with the values before and after.
- **Import**: `ImportAllowlistUseCase` (`messaging/outbound`) runs once per account, when an MCP server, the page or the
  CLI starts after the upgrade (and is retried before each write until it has run): each `send.allowlist` entry becomes an `auto_send` row (groups get `needs_answer`, so a group
  that was allowed before keeps working without a tag), name entries through `allowlist_bindings`; it records the hash.
  A later different list logs one warning per process and is not read.
- **Gate** (`ExecuteOutboundActionUseCase.policyDecision`, after the target is found, before the send switch; the pure
  rule is `SendPolicyRuleService.agentWriteDecision`, which answers send, draft or refuse): Chặn refuses agents and the
  owner; a hidden conversation is "not found" for agents (audited like an unknown target); in groups `send_message`
  needs `in_response_to` (another person's message in this group; the former 24 h age limit `GROUP_ANCHOR_MAX_AGE_MS` was removed for all send modes on 2026-12-15), and `mention_only` needs that
  message to tag the owner by uid; then an agent's text `send_message` into `draft_only`, or into a `needs_answer` group
  answering a message without a tag, is handed to `OutboundDeps.saveAsDraft` (bootstrap composes it from
  `CreateDraftUseCase`, since drafts imports outbound) and returns `drafted`, whatever the send switch says (a draft
  sends nothing); `dry_run: true` only says it would become a draft. Every other write into `draft_only` is refused.
  A diverted send writes no `send_attempts` row: its `drafts` row is the record. The send tool no longer refuses
  `send_message` before resolving its target while sending is off, so that the mode can decide first. Owner origins
  skip the mode's agent rules but not Chặn. Zano-relay's own notices (origin `system`) go only into the linked "Cloud của tôi" thread
  (`OutboundDeps.isLinkedCloudThread`, by default the link the Cloud work records in `cloud_threads`) and are refused
  anywhere else; there they skip the
  send switch, the mode and the hidden flag, so the owner gets draft notices while agent sending is off and a Cloud
  thread set to Chặn or hidden still gets them. The owner answering ok in Cloud
  (origin `owner_zalo`) is treated like `owner_ui`. The account's own uid is **not** "Cloud của tôi": the 2026-12-12
  spike showed Cloud is a separate thread (sending to the own uid fails with code 114), so no rule here keys on the own
  uid; the "Cloud của tôi" work refuses it for every origin, and the linked Cloud thread for every origin but `system`. `CreateDraftUseCase` checks the same rules again, refuses
  only what they refuse, stores `trigger_kind` and `created_via` `send_message`, and keeps its limits (3 waiting per
  conversation, 60 an hour), which come back as the send's refusal. Setting Chặn discards waiting drafts
  (`discard_reason` `blocked`).
- **Reads**: bootstrap fills `McpToolContext.hiddenConversationIds` / `hiddenZaloThreadIds` per call; every read tool,
  search, range, stats, attachment and draft list drops hidden conversations, and a lookup by id or name answers "not
  found". No MCP tool shows the modes (routing rule 3): `list_conversations` is unchanged and `get_sync_status` no
  longer lists the allowlist. `list_drafts` is the only draft tool; `EditDraftUseCase` is deleted, and
  `DiscardDraftUseCase` is the owner's only.
- **Webhook** (§8.1): Chặn and hidden are never recorded; in a `mention_only` group only a tag of the
  owner opens a batch; the policy is read again when the batch closes. Payload gains `send_mode` and `group_trigger`.
- **Page**: tab **Quyền gửi** (defaults, a filterable list with the mode, the group trigger and **Ẩn khỏi agent** per
  conversation, and the history); the Tổng quan send card drops the allowlist count. Paths and config keys sit behind
  the page's shared `DetailDisclosureScreen` (Chi tiết or (i), each value with a Sao chép button; owner UI rule of
  2026-12-12). API: `GET /instances/{i}/conversations`, `PUT …/conversations/{id}/policy`, `GET …/policy-changes`,
  defaults through `PUT …/send-settings`.

**Deviations from §4 to §8:**

- A new feature `messaging/send_policies` instead of tables owned by `messaging/outbound` (§14), because drafts,
  outbound, webhook and the read tools all read the policy; inside outbound that made an import cycle.
- §4's database "MCP send switch" stays dropped (ADR-0010); `send_policy_defaults` replaces §14's `send_settings`.
- §6 step 4 is built as written (since 2026-12-14): a `send_message` in `draft_only` becomes a draft. The draft has no
  `reason` (send_message takes none), and there is no `drafted` attempt status: the tool result says `drafted`, the
  `drafts` row records it.
- §6 step 4: Chặn refuses the owner's draft send too (as §6 says); a hidden conversation still takes the owner's sends.
- `get_policy` is not built, and agents see no mode at all (routing rule 3); refusals and the `drafted` note say what
  happened.
- `notify.conversations` is still read; the mode filters on top of it (§8.1 said it would stop being read). The owner's
  config has no `notify` section, so this changes nothing for him.
- Contacts stay visible for a hidden 1-1 conversation (a contact is not a conversation); CLI `export` and `search`
  are the owner's tools and are not filtered.
- Open point: in a group, `send_image`, `send_file` and `react_to_message` need no `in_response_to`; the mode
  (`auto_send`) still decides. A later change could require an anchor for them too.
- Open point: changing an account default to Chặn does not discard the waiting drafts of conversations that follow
  the default (setting one conversation to Chặn does). Such drafts cannot be sent (Chặn refuses the owner's send) and
  expire after 24 h. `send_settings_http_handler` and CLI `policy defaults` would need the same bootstrap hook as the
  conversation path.
- After the 2026-12-14 review: `get_contact` and `list_groups` leave out hidden groups (before paging),
  `get_sync_status` and the sync summaries drop the states and errors of hidden groups, a policy row created again
  after a reset starts above its old versions, and `CreateDraftUseCase` reads the mode inside its write transaction.

## Rest of phase B, as built (2026-12-15)

Owner decision 2026-12-15 (item 174): build all of it, the button that adds the connection included. Where this section
and §9, §10 or §14 differ, this section holds.

### Send log (§12 item 6)

- `GET /instances/{i}/send-attempts`: filters by action, status, origin and conversation, newest first, paged by id. It
  is a third view of the **Nháp** tab (next to waiting and closed drafts) so the tab row still fits 360 px, and links an
  attempt to its draft.
- `send_attempts` has no status `drafted` (§14 is wrong there): a draft is not an attempt (see "Send modes, as built").

### Ping targets (§10)

- `webhook_targets.json` is written by temp file and rename, 0600, with **no backup copy**. This replaces "the same
  backup-and-rename write as §9.3": an owner rule forbids copies of Zano-relay's own session, data and config, and a
  copy of this file is a copy of the secrets in it. Backups exist only for other apps' files.
- Until the file exists, `notify.webhook_url` acts as one virtual target with the id `config`. The first edit, or the
  daemon's next start, writes it to the file and the key is no longer read. Migration 0015 gives old outbox rows the
  same id, so nothing queued is lost (§14 said NULL), and is additive (see "Upgrade on request").
- Every target has its own delivery lane in the listener: a slow or failing one holds back only itself. Rows of a target
  turned off or deleted are closed as `cancelled`. A file that cannot be read leaves rows waiting; it never drops them.
- Session loss is recorded (`session_incidents`) with no target at all, since the page shows it.
- `kind` can be edited. At most 20 targets. A test to an Orca target asks first on the page and needs `--yes` in the CLI,
  because it starts a real bot run.

### Agent apps (§9)

- The code is the feature `integration/agent_apps` (a new domain, ADR-0001 §3), no longer a bootstrap module (KV-07).
- **Writers.** A writer exists only where it could be checked; the others keep copy and paste (`writable_transports: []`):

| App | Writes | Checked how (2026-12-15) |
|---|---|---|
| Claude Code | stdio, `claude mcp add-json` / `remove --scope user` | run with claude 2.1.347 in a throwaway HOME: add, update, remove, read back |
| Antigravity | stdio, http, file edit | `agy mcp add` and `agy mcp list` in a throwaway HOME use the same file and read both shapes; http is written as `serverUrl`, the key its docs give |
| VS Code | stdio, http, file edit (JSONC) | `code --add-mcp` in a throwaway profile writes the same file name, key and shapes |
| Cursor | stdio, http, file edit | its docs only; the app is not on this machine |
| Claude Desktop | stdio, file edit | its docs only; its file takes no http entry |
| Codex CLI, Gemini CLI | none | not installed, so their `mcp` flags are unchecked; no TOML rewrite |
| Windsurf | none | its docs name two different files for different versions |
| Orca, others | none | as §9.1 |

- **Claude Code over HTTP** stays copy and paste: `add-json` takes the entry as an argument, and every process on the
  machine can read arguments. For the same reason an entry with headers or extra env is not updated by the page.
- **Update for Claude Code** is remove, then add (its CLI has no update). When the add fails, the old entry is put back
  and the answer says so.
- **What "unchanged" means.** A file edit compares the whole file's SHA-256, as §9.3. With Claude Code only our own entry
  is compared: running sessions rewrite `.claude.json` all the time, and its CLI changes only that entry.
- **The edit is text surgery** in JSON and JSONC alike: only the bytes of our entry change. The result is parsed again and
  compared with the old content plus our change before the owner sees the plan. A key written twice, text that is not
  UTF-8, or a server value that is not an object is refused.
- **An update keeps what the owner added**: `--read-only`, other env variables, and fields the template does not own
  (`disabled`, approved tools).
- **The diff** shows our entry with the token masked. Every other server's values and all comments are shown as `…`, since
  three lines of context may hold somebody else's key.
- **Restore** puts the whole file back. It is refused when it would change an entry managed by Orca. It also repairs a file
  that no longer parses; the diff then shows how many lines go, not their text. What an Orca entry says cannot be read from
  broken text, or from a file that writes the name twice, so such a file is restored over only when neither it nor the
  backup names an Orca entry.
- A file that gets the token is left readable by its owner only, whatever its mode was.
- The log is opened before the write, so a change that cannot be recorded is not made.

### Upgrade on request

Until now `web` ran the migrations on every instance it opened. Looking at the page wrote to the database, and a newer
page could migrate it under an older installed listener that went on writing.

- **Opening never migrates an existing database.** Before the data dir is claimed or the database opened for writing, it
  is read for missing migrations. Any missing: `is_upgrade_needed` in `GET /instances`, and every route of the instance
  answers 409 `upgrade_needed`. `web` still starts, and other instances work as usual. A database that is up to date
  is opened as before; opening also claims the data dir marker and sets the file mode.
- **A new database is not an old one.** With no file, or a file without any table, the database is created and migrated
  at once, so a first run works from `web` alone.
- **`POST /instances/{i}/upgrade`** (the button **Nâng cấp**, one at a time per instance) stops the instance's own
  listener however it was installed, migrates, and installs it again from the running build. A plist that is not loaded
  is replaced too, or the old build would start at the next macOS login. A `make daemon-install` job becomes a
  runtime-copy job, as a QR login does (ADR-0008).
- **Refused with nothing changed** (409 `refused`): another live process holds the listener lease, the job's arguments
  cannot be read, or node, config or data sit in a folder launchd cannot read. A label another install uses is left alone
  and does not block: that install does not use this data.
- **A listener that is slow to stop.** Once `bootout` is sent, starting the listener again is our duty. The daemon's stop
  has no limit of its own: it waits for a running sync, then up to 5 s for the webhook. launchd sets the limit, since it
  kills the job at its exit timeout: 5 s by `launchctl print` on macOS 27 (read 2026-12-15), 20 s by default before. Our
  plists do not set `ExitTimeOut`. So the page waits **30 s** (it was 10 s), for **Nâng cấp**, **Bật lại** and logout.
  Both this limit and the 10 minutes below also count by the clock, since one hanging `launchctl print` takes 15 s: the
  answer then comes about 45 s after the stop.
  - Still there after 30 s: 409 `refused`, the data is not touched, and the message says the listener still runs and may
    stop at any moment. The page then looks every 5 s and loads the old job from its own plist once it has gone. Another
    install, upgrade or logout of that label ends this watch; so does a deleted plist. After 10 minutes with the job still
    loaded the page logs a warning and stops looking, so a `bootout` by hand much later is not undone.
  - **Bật lại** fails after the stop because the new plist cannot be prepared (plist or log not writable, disk full, a
    lock held too long): the old plist is loaded again. If it was already rewritten and names a copy that is not there,
    the old text goes back first. That text is read before the stop; a plist that cannot be read counts as none.
  - `bootstrap` refuses the new plist twice: the page keeps loading the new plist, every 5 s for about a minute. This
    holds for every refused install, also when nothing was loaded before it: a second press of **Bật lại**, or the
    install that follows a good **Nâng cấp**. A new press starts that minute again. A job somebody else loads ends it.
    A failed `launchctl print` says nothing about the job, so the page looks again, for at most 10 minutes, then logs it.
  - The message says the listener runs again only when the node and `cli.js` its plist names are there, since launchd also
    takes a plist whose program is gone. It promises retries only when there is a plist to load.
  - **A state that cannot be read.** A failed `launchctl print` is a state of its own (`LaunchdJobState.isUnknown`, with no
    `loaded`), so no reader takes it for a loaded job or for none. An install, an upgrade and a logout read it again
    first: 3 more times, 0.5 s apart, 1.5 s in all. No new read starts after 5 s, because a print that hangs takes 15 s.
    Still unknown: nothing is stopped or deleted, and the message says so. Two cases differ:
    - The install after a good **Nâng cấp** goes on: the upgrade left nothing loaded under the label. launchd refuses a
      second job with one label, so this cannot replace a job another process loaded meanwhile.
    - Unknown for the whole 30 s after a `bootout` is not "still running". The message says the state could not be read.
      **Nâng cấp** and **Bật lại** then watch as above. A logout keeps the session and says how to start the listener.
  - **Logout** deletes the session only when no listener of this instance can be running. A job whose arguments cannot be
    read may be ours, so it refuses the logout too, with the command that stops the job. Once the state is known, the
    logout ends any watch on the label, so nothing loads the listener after it.
  - **Between the upgrade and its install** the page keeps the label, so its own installs and logouts wait. Another
    process (a CLI logout, `make daemon-install`) does not see that. So right before it writes the plist, the install
    checks that the plist is the one the upgrade found, and that a session that was there has not been deleted.
    Otherwise it writes and loads nothing and says why. The session check holds for **Bật lại** too. An upgrade never
    takes the login lock, which a logout holds while it waits for the label, so the two cannot block each other.
  - The page process ends during the wait or the watch: the job may be unloaded with nobody to load it. The plist, its
    runtime copy and the data stay as they were, so launchd starts the old listener at the next macOS login. To get it
    back sooner, the owner opens the page and presses **Nâng cấp**, or **Bật lại** when the data needs no upgrade.
- **A failed migration** starts the old listener again from its own plist, with the second try after 1 s that an install
  has (launchd can answer 5 while it clears the old job). If that fails too, the page keeps trying for about a
  minute. Each migration is one transaction, so earlier ones stay applied; they are additive. A listener that does not
  come back after a good migration is not an error: the answer gives the reason and says to press **Bật lại**. When
  launchd refused the new plist, the page also keeps trying, as above. When the new plist could not be written, nothing
  is loaded until that press or the next macOS login.
- `refreshInstalled` at `web` start skips an instance that waits for **Nâng cấp**: the new listener would migrate as it
  starts.
- **Rejected**: upgrading by itself at `web` start after stopping the listener (looking would still write, and stop a
  running listener); opening an old database read-only (every screen would need to know every older schema).
- **The button is not the only way a database is migrated.** Every other command that opens the database for writing
  (`mcp` without `--read-only`, `sync`, `daemon`, …) migrates as it starts. Agents start
  `npx -y github:vinhmdev/zano-relay … mcp`, which follows `main`, so the first agent session after a release usually
  migrates first, while the installed listener is still the previous release. The page then opens normally, and `web`
  start moves the listener to the new build (`refreshInstalled`).
- **An older listener under a newer page.** The rule below keeps such a listener working, but it does not follow what the
  page changes: v0.1.1 goes on sending to the target `config` after it is turned off. It happens when an agent migrates
  while `web` is already running, with a `make daemon-install` job, with `web` from a git checkout, or when the refresh
  failed. `GET /daemon` therefore compares builds (`running_build`): the id of the package copy (ADR-0008) of the job's
  folder with the page's, then version and number of migrations to tell older from newer. For a folder that is not a
  runtime copy (a checkout) only the package's own files count: its lock file pins transitive versions that an npx install
  of the same build does not get, and no command there could make them equal. For a checkout rebuilt under its running listener, the lease's start is compared with the build time. A listener held by another process is
  `unknown`. **Báo tin** and the listener card then say it, and **Báo tin** stops promising that a change counts at once.
  - `update_by`: **Bật lại** for a job the page installed. For a job from a checkout, the `make` command to run there: the
    page leaves a developer's job alone, as `refreshInstalled` does. Only **Nâng cấp** and a QR login replace it.
  - Limit: two builds with the same version and the same migrations cannot be put in order; a different one is called
    older. **Bật lại** then brings the listener to the page's build. The `make` command brings it to the newest `main`,
    which is the page's build only when the page runs the newest `main` too.
- **Rule for every migration: the previous release's running listener must keep working on the migrated schema.** Its
  INSERT, UPDATE, SELECT and `ON CONFLICT` targets stay valid, and what it writes means the same to the new build. In
  practice: add tables, indexes, and columns that are nullable or have a default; keep every UNIQUE key and index the
  old statements name. Removing anything waits for a later release. Each migration has a test that runs the previous
  release's statements on the new schema.
- **Migration 0015 follows it** (audit 2026-12-15; its first draft rebuilt `webhook_deliveries` with
  UNIQUE (`delivery_id`, `target_id`), which made v0.1.1 lose notifications silently). It only adds `target_id`, default
  `config`, and an index. `delivery_id` stays the unique row key: the plain id for the target `config`, and
  `<id>@<target_id>` for every other target. The receiver sees the plain id in the body and the header.
- **Going back to v0.1.1** with several targets: it sends every waiting row to `notify.webhook_url`, because it knows no
  other target. Only a listener of the new build queues rows for other targets, so this needs a downgrade.

### Phase A notes closed

- `login.lock`: a holder that releases while another process has the lock moved aside for a stale check now also deletes
  the moved file, so the lock cannot come back owned by the page's live pid.
- The CSP no longer allows `blob:` images; the QR is a `data:` URL.
- `login.scanned_by` is shown while the login waits for the confirmation on the phone.
- A failed poll of a running sync or phone pull no longer ends the polling. It stops on 401, 403, 404 and on a final state.

## Consequences

- Positive: the owner sets permissions in one place, live, for every agent; drafts give agents a safe way to help in
  conversations they may not send to; enforcement is in one use case; the UI adds no always-on process.
- Negative: a second unit root and a build step for the page; one migration with a table rebuild; `send.allowlist` in
  config stops being read after the import (README and example config change); the daemon gains a small poller for
  `phone_sync_requests` and a notice poster plus reply matcher for "Cloud của tôi"; the Cloud channel depends on
  behaviour of Zalo that is still UNVERIFIED (spike S1).
- The UI can now write files of other apps (§9.4): a deliberate, bounded code-execution path with diff, backup and
  log.
- Docs to update when built: glossary (send ceiling, MCP send switch, send mode, group trigger, send policy, draft,
  phone sync request, config UI; `allowlist` marked superseded), domain-map (new
  features and tables), database.md, README, known-violations (none expected).
- Tests: gate order per origin and mode (unit), trigger checks with mention fixtures, import idempotence and the live
  config shape (`enabled: false`, non-empty allowlist → switch off, rows `auto_send`), request checks on every write (wrong
  Host, foreign Origin incl. another local port, missing Origin, cross-site Sec-Fetch-Site, non-JSON type), version conflicts, phone sync request picked up by a fake
  daemon, UI process exits cleanly on SIGINT mid-sync, bundle size; Cloud reply matching (quote, code, single open
  draft, unrelated note left alone, Zano-relay's own posts ignored), grace-period recall and edit, stale `ok` vs `ok!`,
  auto-discard on the owner's own reply and on block, webhook filter per mode and trigger (record time and close
  time), MCP refused on the Cloud conversation; agent-app adapters on fixture files (other entries and key order
  untouched, JSONC comments kept, Orca-managed and conflicting entries refused, hash change → 409, backup and restore,
  symlink outside `$HOME` refused, no request field can set a command or path), token masking in diffs and snippets,
  ping-target file write and reload, URL never returned after save, test event, one delivery per target.

## Before building

- **S1 (spike, real account, about an hour):** send a text from Zano-relay to the account's own uid and confirm it
  lands in "Cloud của tôi"; reply to it from the phone with Zalo's Reply and confirm the listener delivers it with
  `quote_msg_id` / `quote_cli_msg_id`; recall and edit a reply and confirm the `message_events`. Run on a named QA
  instance, never on the owner's live daemon without his go-ahead. Done 2026-12-12 with the owner's go-ahead for each
  step: the own uid is refused, "Cloud của tôi" is another thread, replies carry the quote, recall and edit do not
  exist there (see "Cloud review, as built").
- **S2:** confirm Claude Code channels' current status and whether a custom server needs a development flag, before
  promising option (4) of §8.2.
- **S3:** before each agent-app adapter is built, confirm its file path, key names and CLI flags against that app's
  current docs and a real install (Claude Desktop, Codex, Cursor, Windsurf are not installed on the owner's Mac; use a
  QA machine or the snippet-only fallback).

## Open questions (for the owner, through Claude Project Manager)

- **Q2. How does the owner learn drafts are waiting?** Settled by the Cloud channel: each draft is a notice there (or a
  digest above the cap). The UI header and `zano-relay status` also show the count. Confirm.
- **Q3.** When the MCP send switch is off, may a draft he approves (Cloud or UI) still be sent? Recommended: yes.
- **Q4. Default mode** for conversations he has not set. Now that draft and allow both ping agents, the default
  decides how often agents wake and how many notices reach Cloud. Recommended: 1-1 `draft_only`; groups `draft_only`
  with trigger `mention_only` (groups ping only when he is tagged). Stricter: `blocked` until he opens a conversation.
- **Q5.** Does `@All` in a group count as "tagged me"? Recommended: no.
- **Q6.** Images and files in drafts: recommended not in v1 (text only).
- **Q7.** `needs_answer` without a mention always drafts in v1 (PM's suggestion). Confirm.
- **Q8.** His live limits are 2 messages/minute and 5/hour, and approved drafts count against them. Keep, or raise
  (for example 5/min, 30/h, the defaults)?
- **Q9. Does Block also hide the conversation from agents' reads** (`list_conversations`, `get_messages`,
  `search_messages`, attachments, export)? Recommended: **no**, keep Block = no ping and no writes, and add a separate
  per-conversation switch "Ẩn khỏi agent" (`is_hidden_from_mcp`) for private chats. Reason: hiding touches every read
  tool and search, and he may still want agents to search or learn from a conversation they must never write to.
- **Q10.** Any non-command reply to a notice is sent as written after a 10 s grace (recall to cancel). Keep 10 s, or
  require a prefix for custom text? Answered 2026-12-12: neither. Exactly two commands, "ok" and "huỷ"; any other reply
  sends nothing; editing is done on the page (see "Cloud review, as built").
- **Q11. Ping for users outside Orca:** recommended default pull mode (`list_unread`), webhook documented, Claude Code
  channel as opt-in later, no built-in runner in v1. His own path stays the Orca webhook.
- **Q12.** May the UI write other apps' MCP config files (plan, diff, backup, his click to apply), or snippets only?
  Recommended: write for known apps, never for entries Orca manages; snippet for Orca and unknown apps.
- **Q13.** Connect apps over stdio (no token in their files; recommended) or over the daemon's HTTP (needed only for
  sending files and phone sync from an agent; the token then sits in that app's config)?
- **Q14.** Webhook URLs kept in a 0600 file next to the instance config (recommended, keeps ADR-0004's "never in the
  database") or in the macOS Keychain (stronger, but the launchd daemon and every UI start must unlock it)?
- **Q15.** The Test button on an Orca target starts a real bot run once. Acceptable?
- **Q16.** Several ping targets per instance, each choosing its events (recommended), or one URL per instance as today?
