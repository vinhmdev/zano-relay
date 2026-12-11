# ADR-0002: One listener owner (the daemon), many MCP readers

- Status: accepted (2026-12-09); names (CLI, `ZANO_RELAY_*`) as set by [ADR-0006](ADR-0006-rename-to-zano-relay.md)
- Deciders: Vinh (owner), via the orchestration coordinator (messages "one listener owner" and "automatic sync + team-trial quality bar").
- Related: [ADR-0001](ADR-0001-adopt-structure-constitution.md), [glossary](../glossary.md), [domain map](../domain-map.md), [database](../database.md)

## Context

The MCP server lets AI agents (Claude Code, Codex, Cursor, Antigravity) read the archive and, when the owner turns it on,
send. Each agent starts its own `zano-relay mcp` process over stdio, so several processes share one SQLite file and one
Zalo account at the same time.

Zalo Web allows **one websocket listener per account**. A second listener makes Zalo close one of them (code 3000), and
messages that arrive in between are lost. zca-js 2.4.0, read from its source (`dist/apis/*.js`, tag `v2.4.0`):

| Call | Needs the listener? | Evidence |
|---|---|---|
| `sendMessage` (text, mentions, quote) | No: one HTTPS POST | `apis/sendMessage.js` |
| `sendMessage` with an image attachment | No: upload and send are HTTPS | `apis/uploadAttachment.js` (image branch returns the upload response) |
| `sendMessage` with a video or other file | **Yes**: the upload result is completed by a websocket message (`wsData`) | `apis/uploadAttachment.js` (`fileType` `video` / `others` branch) |
| `addReaction`, `undo`, `sendSeenEvent` | No: HTTPS | `apis/addReaction.js`, `apis/undo.js`, `apis/sendSeenEvent.js` |
| `getAllFriends`, `getAllGroups`, `getGroupInfo`, `getGroupMembersInfo`, `getCloudMessage` | No: HTTPS | `apis/*.js` |
| `syncMessages` (phone sync) | **Yes**: the phone's answer comes over the websocket, and zca-js requires a listener that is already started and has its `cipher_key` (it throws otherwise); `ZcaClientAdapter.syncFromPhone` starts a temporary one (`TemporaryListenerAdapter`) when this process holds none | `apis/syncMessages.js` (doc comment: "The listener must be started before calling this function") |
| `listener.requestOldMessages` (catch-up) | **Yes**, and only after `cipher_key`: before it the request is dropped, so the listener asks on `cipher_key`, not on `connected` | `Listener.requestOldMessages` |

`selfListen: true` makes the listener echo every message this account sends, from any device, with the same `msgId` as
the send response plus the `cliMsgId`.

UNVERIFIED (the source cannot prove it, and the tests never touch Zalo): whether several processes using **the same
cookie for HTTP calls only** are ever treated as a second session by Zalo. Nothing in zca-js opens a websocket for those
calls, and Zalo Web itself makes HTTP calls from several tabs, but Zalo's server behaviour is not documented.

## Decisions

### 1. The daemon is the only listener owner

- `zano-relay daemon` (`make daemon`, or launchd via `make daemon-install`) is the long-running process. It runs the
  listener (`RunListenerUseCase` with `holderKind: "daemon"`), the periodic sync, media auto-download, and optionally
  MCP over HTTP.
- Ownership is a row in `listener_leases` (one per account: holder, pid, host, heartbeat every 15 s). A lease whose
  process is gone (same host) or whose heartbeat is older than 60 s can be taken over. `listen`, `daemon` and
  `sync --phone-sync` take it; a second taker is refused (exit 4 for `daemon` and `listen`). `daemon` and `listen` first
  read the lease table and stop before logging in to Zalo when a live holder exists; under launchd the daemon waits
  instead of exiting (ADR-0003).
- **`zano-relay mcp` over stdio never listens.** Its tool context gets a `ListenerControl` that owns nothing (`NO_LISTENER` in `mcp_module.ts`). The tools that need the
  websocket say so and point at the daemon: `send_file` (refused unless this process owns the listener **and** it is connected with its `cipher_key`; an upload Zalo does not confirm within 2 minutes is reported `failed`, "may have been sent"), `sync_from_phone` (refused unless
  `ctx.listener.ownedHere()`), and `catch_up_messages` (in a stdio process it pulls group history over HTTP and reports the owner,
  which catches up 1-1 chats by itself on every connect).
- `listen` stays as the foreground CLI for people who do not want the daemon. It takes the same lease, so `listen` and
  the daemon never run together.

### 2. Shared state goes through SQLite, not through a broker

There is no IPC between processes. What must be shared lives in the database, written inside `BEGIN IMMEDIATE`:

| Concern | Table | Rule |
|---|---|---|
| Who listens | `listener_leases` | one row per account |
| Zalo call pacing | `pacing_slots` (`core/pacing`) | every Zalo call of an account, from any process, is ≥ `pacing.min_delay_ms` (default and floor 1500 ms) after the previous one |
| Send limits | `send_attempts` | `per_minute` / `per_hour` count `pending` + `sent` + `failed` rows across all processes; the count and the insert are one transaction |
| One sync at a time | `sync_runs` | `SyncRunRepository.startExclusiveSyncRun` checks for a live `running` sync of the account and inserts in one transaction; a second one gets `AccountSyncBusyError` |

WAL plus `busy_timeout = 5000` keeps readers and the one writer from blocking each other; the three-client integration
test checks for `SQLITE_BUSY`.

### 3. `sync_now` runs in the calling process, over HTTP only

The choice was between doing the HTTP part directly and queueing a request for the daemon. **Direct** was chosen:

- Every Zalo call `sync_now` makes (friends, groups, members, `getCloudMessage`) is HTTP-only, so no listener is needed.
- It works when no daemon runs (an agent can refresh the archive on its own), and the caller gets the result, not a ticket.
- Pacing and exclusivity are already cross-process (decision 2), so a stdio `sync_now` and the daemon's periodic sync can
  neither burst nor overlap: the second gets `busy` and the tool reports it.
- The tool waits up to `wait_seconds` (default 25, max 55, under typical agent tool timeouts). After that it returns
  `status: "running"` and the sync continues in that process; `get_sync_status` shows the result later.

A queue would have needed a daemon-side poller and a result channel, and would not work without the daemon.
`sync_now` has no 1-1 scope because Zalo Web has no 1-1 history API (see "Kéo được gì, không kéo được gì" in docs/development.md).

### 4. Periodic sync and catch-up are the daemon's defaults

- `PeriodicSyncUseCase` runs an account sync every `sync.interval_minutes` (default 360, minimum 15) over
  `sync.scopes` (`contacts`, `groups`, `group_history`). The first run is 60 s after start. When another sync holds the
  account it retries after `min(interval, 10 min)`; after an error it backs off `5 min × 2^(n-1)`, capped at the interval.
  It resumes from `sync_state` checkpoints, so a run that stops halfway loses nothing.
- Catch-up on every connect and reconnect (`listener.catch_up: true`) asks Zalo for messages newer than the newest
  stored one.
- `sync_from_phone` runs only in the daemon, reusing its own listener (`PhoneSyncOptions.listenerRunning`), because it needs a
  websocket and the owner's confirmation tap on the phone.

### 5. Writes to Zalo are send, react, undo and mark-read only

- They are registered only when `send.enabled` is true (default false). `send.dry_run` (default true) and the per-call
  `dry_run` argument validate and audit without calling Zalo; the config value wins.
- Targets must match `send.allowlist`, by Zalo thread id only (a local `conversation_id` is a row id of one database
  and is not accepted). A name in the list (optionally `user:` / `group:`) is bound to a Zalo thread id once, and only
  when exactly one conversation has that name; the binding is stored in `allowlist_bindings` (migration 0003) and
  shared by every process, so a later rename, a new look-alike or a new agent session cannot redirect sends. Only the
  owner can reset a binding (`zano-relay allowlist --reset`). Empty means nobody.
- Every attempt is a `send_attempts` row, whatever its outcome.
- After a successful send the message is stored at once with `source = 'sent'`, the lowest content rank. The listener
  echo carries the same `msgId`, so the upsert on `UNIQUE (account_id, msg_id)` completes that row (content source,
  `cli_msg_id`) instead of adding a second one, and does not count as an edit.
- `undo_message` recalls ("thu hồi") the owner's own message for everyone, and needs its `cliMsgId` (from the row or the
  raw payload).

### 6. HTTP transport

- Off by default. `mcp --http` or `daemon --http` (or `http.enabled`) serves Streamable HTTP at
  `http://127.0.0.1:<port>/mcp`, stateless (a fresh server and transport per POST, JSON responses).
- It binds 127.0.0.1 only and refuses to start without a token of at least 32 characters (`http.token` or
  `ZANO_RELAY_HTTP_TOKEN`).
- The bearer token is compared as SHA-256 digests with `timingSafeEqual`; it is never logged. The `Bearer` scheme is
  matched case-insensitively (RFC 9110).
- The `Host` header must be `127.0.0.1:<port>` or `localhost:<port>`, and a browser `Origin`, if any, must be local
  (DNS-rebinding guard, 403).
- Bodies over 4 MiB get 413 (from `Content-Length`, or while counting a chunked body). Only POST is accepted (405 otherwise).

### 7. stdio hygiene

In stdio mode stdout carries only MCP frames: `serveStdio` redirects `console.log/info/debug` to stderr, and every log
goes through the redacting logger to stderr. The integration test runs the built `dist/cli.js mcp` and parses stdout as
JSON-RPC.

### 8. Where the code lives

- `src/bootstrap/mcp_module.ts` builds the tool context and server and serves stdio or HTTP.
- `src/bootstrap/daemon_module.ts` composes listener, periodic sync, media auto-download and HTTP.
- `bootstrap/cli_module.ts` registers the `mcp`, `daemon` and `init-config` commands. They compose many features, so they
  sit in bootstrap (KV-07).
- Each feature contributes its tools from `interface/<noun>_tool_handler.ts`.
- New features: `sync/listener_leases`, `messaging/outbound`, `media/media_files`. New infrastructure:
  `core/pacing/shared_pacing_adapter.ts` and `shared/config/app_config.ts`.

## Consequences

- Positive:
  - Any number of agents can read and (when allowed) send at the same time without fighting over the websocket. Pacing
    and limits hold across all of them.
  - The archive keeps itself fresh without an agent asking (periodic sync plus catch-up).
  - Agents work without the daemon too: reads, `sync_now`, text and image sends all work from stdio.
- Negative:
  - Without the daemon, nothing receives 1-1 messages in real time, and `send_file` and `sync_from_phone` are unavailable.
  - Cross-process coordination relies on SQLite locks and heartbeats. A process frozen for more than 60 s can lose its
    lease to another process.
  - The UNVERIFIED point in the context (HTTP calls from several processes on one cookie) can only be settled on a real
    account. If Zalo ever objects, the fallback is to route every Zalo call through the daemon's HTTP MCP and have stdio
    instances read only.
