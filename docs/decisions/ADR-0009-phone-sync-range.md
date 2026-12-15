# ADR-0009: Phone sync takes any range, all history included

- Status: accepted (2026-12-10)
- Deciders: Vinh (owner), decision of 2026-12-10, verbatim: "kéo lịch sử từ điện thoại đang bị giới hạn cứng tối đa
  30 ngày, hãy cho khoản thời gian dynamic hơn, hoặc kéo all".
- Refines: [ADR-0007](ADR-0007-local-config-ui-and-send-policy.md) §5 (the page's phone sync). Its queue, lease and
  runner rules stand unchanged.
- Related: [glossary](../glossary.md) (phone sync, phone sync range, phone sync progress),
  [database](../database.md) (`phone_sync_requests`, migration 0008), contract
  `contracts/config_ui_api.openapi.yaml` 0.5.0 (`PhoneSyncRequest.since`, `PhoneSyncProgress`).

## Context

Phone sync (`sync --phone-sync`, MCP `sync_from_phone`, the page's "Kéo lịch sử từ điện thoại") asks the owner's phone,
through zca-js `api.syncMessages`, to send its history. The owner found it capped at 30 days. Where that cap really was,
checked on 2026-12-10 against branch main 8fc1deb and `node_modules/zca-js` 2.4.0:

| Place | What it did | Cap? |
|---|---|---|
| `apps/config_ui/.../sync_screen.tsx:107-111` | `PHONE_SINCE_OPTIONS` = 1, 7, 30 days, a `<select>` with nothing else | **yes: the only hard cap** |
| `Makefile:17,193-194` | `SINCE := 30d` passed to `sync --phone-sync --since` | default only, any value accepted |
| `src/domains/sync/account_sync/interface/account_sync_handler.ts:21` | `--since` through `TimeService.parseTime`, default `14d` | no |
| `src/domains/sync/phone_sync_requests/interface/phone_sync_request_http_handler.ts:13,47` | `since` ≤ 40 chars through `parseTime`, default `7d` | no |
| `src/domains/sync/account_sync/interface/sync_tool_handler.ts:175,186` | MCP `since` through `parseTime`, default `7d` | no |
| `src/core/time/time_service.ts` `parseTime` | `<n>d` with any n, dates, ISO, epoch ms; no `all` | no (but no word for "everything") |
| zca-js `dist/apis/syncMessages.js` | `from = options.from ?? 14 days ago`; one conversation query `{ from, to: MAX_SAFE_INTEGER, limit: 2147483647 }`, then message queries `{ partition, from, to: lastTs, limit: 2147483647 }` in groups of 30 conversations | **no window, no row limit** |
| zca-js `dist/sync/session.js` | one request per group (cmd 590, `batchSize: 2000` per upload batch), 120 s to confirm, 30 s between batches | no time limit; a stalled phone fails after 30 s |

So the protocol request carries the start we give it and no end or size limit. What the phone then sends is the
phone's business: it can only send what it still keeps (deleted messages, or history older than a Zalo reinstall
without a backup, are gone), and whether it trims a very old `from` was **not checked against a real phone**
(UNVERIFIED: no real Zalo call is allowed in this work). "All" therefore means "everything the phone will send", and
the help, the page and the MCP description say so.

## Decisions

### 1. One range parser for every surface, with `all`

`TimeService.parseSince` (core/time) is the only parser of a phone sync start: the CLI `--since` (through
`CliContextAdapter.sinceArg`), the page route `POST /instances/{i}/phone-sync-requests` and the MCP tool all call it.
It accepts every `parseTime` form with no cap on how far back (`400d`, `2019-01-01`, ISO, epoch ms) plus `all`
(case-insensitive) = epoch 0. It refuses a start in the future (nothing to pull) and a relative start before 1970
("dùng all"). The page sends one of three shapes, `<n>d`, `YYYY-MM-DD` or `all`, and checks the obvious mistakes first
(days < 1, no date, a future date); the server checks again with the same parser.

`all` is stored as `since_ms = 0` and shown as "toàn bộ lịch sử".

### 2. Defaults stay where they were

`sync --phone-sync` without `--since` = 14 days; `make sync-phone` = `SINCE=30d`; the page and MCP = 7 days. A wider
range is always an explicit choice of the owner: a longer range costs the phone more work and the account more calls.
`--since` without `--phone-sync` is now an error instead of being ignored.

### 3. Progress is visible while it runs

A long range can take minutes. `RunAccountSyncUseCase` folds zca-js progress events (phone status, conversation count,
messages per group of 30 conversations) and its own id lookups into a `PhoneSyncProgress`
(`PhoneSyncProgressService`): stage `waiting_phone` → `receiving` → `resolving_ids` → `saving`.

- CLI and daemon log: one Vietnamese line per change ("Điện thoại: đã nhận 30/90 hội thoại, 4.210 tin."), replacing
  the raw JSON lines.
- Page: the runner (daemon or `web`) writes it to `phone_sync_requests.progress_json` (migration 0008) at every
  change, only while the request is open; `GET …/phone-sync-requests/{id}` returns it as `progress`; the page shows
  the line and a bar of conversations received.

### 4. Pacing: the id lookups go through the account's pacer

`syncMessages` itself makes one websocket request per 30 conversations and the phone paces the uploads; we cannot and
do not speed that up. After the phone has sent everything, zca-js asks Zalo for the real ids with
`api.decryptGlobalID`, one HTTP call per 50 ids, back to back with no pause. A sync of all history can mean thousands of
ids, so hundreds of calls in a burst. `ZcaClientAdapter.syncFromPhone` therefore wraps `api.decryptGlobalID` for the
length of one sync so that each lookup first awaits `PhoneSyncOptions.beforeIdLookup`, which the use case points at the
account's shared pacer (`pacing.min_delay_ms`, ≥ 1.5 s, shared with the daemon, MCP and every other process; the same
pace every other Zalo call keeps). Each lookup counts as an API call, and a stop that has not already ended the sync
(see §5) ends it at the next lookup. The original function is put back when the sync ends, however it ends. Cost: about
1.5 s per 50 ids, so roughly 2–3 minutes for 5 000 distinct senders and conversations, on top of the phone's own time.

The wrapper relies on zca-js 2.4.0 reading `api.decryptGlobalID` off the API object at call time
(`dist/apis/syncMessages.js` `resolveIds`); a zca-js upgrade must re-check it (the adapter test reproduces that shape).

### 5. Idempotent, not resumable

- **Idempotent.** Every message is one row per `(account_id, msg_id)` (`messages` UNIQUE, migration 0001); a message
  the phone sends without a global id (`msgId "0"`) is keyed `cli:<sender>:<cliMsgId>` (`MessageMapper.fromSyncedMessage`).
  Running the same or an overlapping range again inserts nothing twice (tested: re-run of all history, the cli-id-only
  message included).
- **Not resumable.** zca-js returns the whole result only at the end, in memory; there is no cursor to continue from,
  and asking in several windows would mean several sync sessions, each of which may need the owner's confirmation on
  the phone. A sync that fails while the phone is still sending stores nothing from that attempt; one that fails while
  saving keeps the conversations already saved (one transaction each; see the amendment below). Either way the owner
  runs it again, and thanks to idempotency that is safe. `sync_state` scope `phone_sync` records the requested start and
  when it last completed.
- **A stop is not immediate while the phone is sending.** zca-js `syncMessages` takes no abort signal, so while the
  phone is sending, a stop takes effect only when the phone finishes or stalls: zca-js gives up after 120 s without a
  confirm (or without the phone coming back from the background) and after 30 s without the next batch
  (`dist/sync/session.js` `confirmTimeout`, `batchTimeout`). Per path:
  - CLI `sync --phone-sync`, and the page running it with no daemon, start a listener only for the sync: Ctrl+C,
    Tắt trang or a lost listener lease closes that listener at once and the sync fails right away
    (`TemporaryListenerAdapter`); the phone's session is left to time out on its side. A stop during the id lookups
    ends the sync at the next lookup (§4).
  - Over the daemon's own listener (the daemon serving the page's request, MCP `sync_from_phone`) there is no such
    shortcut: the daemon's shutdown waits for a running phone sync to end (`ServePhoneSyncRequestsUseCase.stop`), which
    is when the phone finishes or stalls, plus the paced id lookups.

## Consequences

- The owner can pull 90 days, a year, from a date, or everything, from the CLI, the page or an agent.
- A very long range keeps the phone busy and the run open for minutes; the page and the CLI say so before it starts
  ("Khoảng dài có thể mất nhiều phút"). MCP `sync_from_phone` answers within `wait_seconds` (≤ 55 s) and the sync goes on
  in the daemon; `get_sync_status` shows the `phone_sync` state.
- The real limit on how far back is the phone's storage, which this project cannot see or test without a real account.
  If a real run shows the phone trimming old ranges, that is recorded here and in docs/development.md, not hidden.

## Amendment 2026-12-15: one bad message ends nothing, and an early stop is never "done"

Found on the owner's install: both full pulls (625 conversations, 258,118 messages) stored 9 to 12 conversations and then
failed with `cannot store REAL value in INTEGER column messages.ttl`, yet the request rows said `done` with an empty reason.

- **Cause.** zca-js 2.4.0 decodes protobuf fields of kind `number` (`ttl`, `timestamp`, `lastTs`, …) as
  `Number(unsigned 64-bit varint)` (`dist/sync/proto.js`). A `ttl` of -1 is written as the varint 2^64−1 and arrives as the
  double 1.8446744073709552e19. The phone path wrote `meta.ttl` unconverted (the listener path used `toInt`), node:sqlite
  binds it as REAL and the STRICT INTEGER column refuses. The pull's single catch ended it, after the conversations
  already saved (each conversation is its own transaction). Reproduced through the real decoder with a one-message chunk.
  The phone's real value was not seen (UNVERIFIED); any fraction, infinity or integer beyond 2^53−1 fails the same way.
- **One conversion.** `TimeService.toInt` returns a safe integer or `null` (never a fraction, `NaN`, an infinity, a Long
  object or an integer beyond ±(2^53−1)); every number the phone path writes to an INTEGER column goes through it
  (`MessageMapper`: `sent_at`, `ttl`, mention `pos`/`len`/`type`, attachment size and dimensions). A message whose time
  is unusable is skipped; a mention whose position is unusable is dropped.
- **Blast radius.** `IngestPayloadUseCase.messagesBatchSkippingRefused` writes a conversation in one transaction; if the
  database refuses a row for its value (`DatabaseAdapter.isRowFault`: STRICT datatype, NOT NULL or CHECK, or a value
  node:sqlite cannot bind or read) it writes the conversation again in one transaction with a SAVEPOINT per message and
  skips exactly the refused ones, counted in `phoneMessagesSkipped` and logged by reason only; counters and pending
  hooks of a refused message roll back with it. Any other error (foreign key, unique key, trigger, disk full, locked,
  corrupt, a bug) is not about one message and ends the pull as an error. Hooks run after the commit and a hook error is
  never taken for a refused row.
- **Report.** `AccountSyncSummary.phoneStoppedBecause` is set when the pull ends before it was whole (including a phone
  that sent nothing but errors). The request is then `error` with `reason` and the partial `result` (contract
  config_ui_api 0.10.1, which says what differs from v0.2.0); the CLI exits 1; MCP `sync_from_phone` answers an error result. A run that only skipped
  messages is `done` with the count. No migration: `result_json` and `reason` already exist, and a v0.1.1 listener
  keeps working. Rows a v0.1.1 listener wrote as `done` with a `phone_sync: …` or `phone sync partition …` entry in `result.errors` are shown as
  `error` on read (the stored row is not rewritten).

### Round 1 of the review (same day; released in v0.2.1)

An independent review and QA of the amendment above led to these changes; none needs a migration.

- **Too many messages not stored is judged at the end.** Refused or unusable messages never end the save loop (only a
  fault that is not about a row, a stop, a cancel or a lost lease does): v0.2.0 judged running totals (over 5 % after 20
  messages) and stopped a 2,000-message pull on 2 odd messages in the first conversation, and every re-run at the same place.
  After everything that arrived is stored, the final totals decide with one rule that counts both kinds of message not
  stored (no usable time, or refused by the database): nothing stored at all (3 or more messages, all skipped), or at
  least 5 not stored and at least 10 % of those seen, ends the pull as `error` with the counts
  (`quá nhiều tin không lưu được (N/M tin; các tin còn lại đã lưu): …`) and the two causes apart (`K tin không có thời
  gian dùng được; J tin bị cơ sở dữ liệu từ chối (reason ×n; …)`). One odd message in a 3-message pull, or a handful in
  thousands, stays `done`; a pull missing a quarter of its messages never says `done` (QA's 480 of 1,760 feed ends
  `error` with 1,280 stored). The check also catches our own bug that hits every message (node's `ERR_INVALID_ARG_TYPE`
  for an undefined value). A re-run gives the same result, so the text never tells the owner to pull again for those
  messages (`phone_too_many_not_stored`, contract 0.10.1); with failed history
  parts as well, both are named and a re-run is advised only for the parts. The thresholds are in `PhoneSyncReportService`.
- **A pull with failed history parts is incomplete.** After everything that arrived is stored, a pull whose phone failed to
  send N parts ends `error` ("điện thoại không gửi được N phần lịch sử"), exits 1 and is `stopped_early` in MCP; the
  `sync_runs` row agrees. Rows a v0.1.1 listener stored as `done` with only partition errors read as `error` too, as
  v0.2.0 already shows them.
- **Counts say what is stored.** `phone_conversations` counts conversations with at least one message stored and no
  failed part; `phone_conversations_without_messages` counts those that arrived with nothing storable.
- **A stop is heard while saving, in a pull the page runs.** The save loop yields to the event loop after each conversation,
  then checks the stop signal and the lease-loss signal: a cancelled pull ends cancelled/stopped, a lost lease ends
  `error`, and what is stored stays, with the stored count in the stop's text. The stop signal is the `web` process's
  (Ctrl+C, Tắt trang); the daemon passes none to its pulls, so a pull in the background listener saves to the end before
  the daemon's shutdown goes on. Each conversation is an independent committed transaction, so a writer or a second process in between breaks
  nothing; the lease still excludes a second pull.
- **A locked database at the end.** `sync_runs` closing is retried on busy errors (4 retries with backoff); if the
  database stays locked, the pull's own outcome is still returned and the row stays `running` until the next start closes
  it as `error` (dead process, or no heartbeat for 5 minutes), as for a killed process. The `sync_state` write in the
  failure path is guarded the same way.
- **The reason is redacted at its source** (`SecretRedactionService.redactText`), so the page, CLI and MCP print the same
  text. The page says the plain sentence first and keeps the technical reason under "Chi tiết lý do dừng".
- **After updating, the background listener must run the new build before pulling again**: the pull runs in the process
  that holds the listener, and an old process runs the old code. Opening the page with `npx` moves a listener the page
  installed to the new build by itself (`refreshInstalled`); **Bật lại** is only for a card that says the build is older or
  that the listener is stopped, and a `make daemon-install` job is restarted with that command (see CHANGELOG and development.md).
- **A pull that saved everything is not "stopped midway" either.** When the only problem is that too many messages could
  not be stored (`phone_too_many_not_stored`, no failed history part) the save ran to the end: the page, CLI and MCP say
  "đã lưu xong nhưng quá nhiều tin không lưu được", with the counts and the advice not to re-run for those messages
  (`PhoneSyncReportService.isSavedButNotStored`). The request stays `error`, the CLI exits 1 and MCP keeps
  `status: "stopped_early"` and its result fields. A pull with failed history parts, or one that was stopped, keeps
  "dừng giữa chừng".
- **A time a JavaScript Date cannot hold is no usable time.** `fromSyncedMessage` treats a `ts` above 8.64e15 ms as none: the
  message is skipped and counted with the others. Stored, it gave NaN dates in MCP and broke the CLI's stats. Times of 0
  and below are left as they are. Live, cloud-history and old messages go through `fromZaloMessage`, which never drops a
  message and does not judge the time.
- **An error that never got anywhere is not "stopped midway".** A request nobody picked up in 60 seconds, or that the phone
  declined, has no conversations received or stored, no failed part and no refusals: the page shows its real reason as the
  plain error text, and the CLI and MCP say "không xong: <reason>" without "dừng giữa chừng" or "chạy lại để bổ sung phần
  còn thiếu" (`PhoneSyncReportService.hasProgress`). The sentence and its Chi tiết disclosure are for a pull that got
  somewhere.
- **The error text is redacted once**, where the error is caught, and that one text is written to `sync_state.last_error`,
  `summary.errors` (so `sync_runs.error`, MCP `errors` and `result_json.errors`) and `phoneStoppedBecause`.

