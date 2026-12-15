# ADR-0004: Webhook notifications for new messages and session loss

- Status: accepted (2026-12-09); header and user-agent names superseded by [ADR-0006](ADR-0006-rename-to-zano-relay.md)
- Amended 2026-12-15 by [ADR-0007](ADR-0007-local-config-ui-and-send-policy.md) ("Rest of phase B, as built"): several
  ping targets per instance, kept in `webhook_targets.json` instead of `notify.webhook_url`, with one outbox row and one
  delivery lane per target (migration 0015). The payload and retries here are unchanged.
- Deciders: Vinh (owner), via the orchestration coordinator (task "webhook on incoming messages,
  session-lost alert, daemon 24/7"), and fix round 1 of its review and QA.
- Related: [ADR-0001](ADR-0001-adopt-structure-constitution.md) (domains), [ADR-0002](ADR-0002-single-listener-daemon.md)
  (one listener owner), [ADR-0003](ADR-0003-per-user-data-dir-and-daemon-exit-codes.md) (launchd exit codes),
  [glossary](../glossary.md), [domain-map](../domain-map.md), [database](../database.md)

## Context

The owner wants an automation (an Orca `webhook.call` automation, or anything that accepts a POST) to wake up when a
Zalo message arrives, in any conversation, 1-1 or group, and to hear about it when the Zalo session dies so they can log
in again. The daemon already owns the only listener and runs 24/7 under launchd. Sending is out of scope: `send.*` is
unchanged.

The receiver is told *that* something happened, not *what* was said: it reads the messages back through MCP
(`get_messages`) with the ids in the payload. Messages often come in bursts (a group discussion, someone typing five
lines), so one POST per message would flood the receiver. The daemon also restarts, loses the network, catches up on
reconnect and pulls group history every six hours; none of that may replay old messages as news.

## Decisions

### 1. A new domain `notification`, feature `webhook`

Telling the outside world about events is not getting data in (`sync`), not what was said (`messaging`) and not a
read-only view (`reporting`). It has its own change rate (receivers, payload versions, retry policy) and its own failure
modes (an HTTP endpoint that is down, slow or refuses). It becomes the seventh domain, which is within the
constitution's 4–8 range; `scripts/structure_check_script.ts` lists it.

`notification/webhook` owns three tables (migration `0004_webhook_notifications.sql`):

| Table | Holds |
|---|---|
| `notification_batches` | Per conversation: the open batch of new messages waiting for its debounce window, and the watermark (newest message time already notified). |
| `webhook_deliveries` | The outbox: one notification per row, `pending` → `delivered`, `failed` or `cancelled`. |
| `session_incidents` | One row per session loss, open until the listener connects again. |

It reads conversations through `messaging/conversations` and the account through `identity/account`, and takes the
`NewMessage` type from `sync/ingest` and `SessionLostReason` from `identity/session`. **No other domain imports it
except `reporting`** (row counts), so there is no domain cycle:

- ingest and the listener expose hooks (`IngestHooks.onNewMessages`, `ListenerHooks.onConnected` / `onSessionLost`);
- `bootstrap/daemon_module.ts` plugs the webhook into the daemon's listener, and `bootstrap/cli_module.ts` hands
  `listen` a `ListenerCompanionFactory` that builds it (the listener feature only knows the `ListenerCompanion` shape);
- `get_sync_status` (in `sync/account_sync`) shows the `webhook` block through `McpToolContext.statusSections`, which
  `bootstrap/mcp_module.ts` fills.

The depcruise rule `notification-is-a-consumer` enforces this (`no-circular` only sees module cycles, not domain ones).

### 2. Configuration, and the URL as a secret

```yaml
notify:
  webhook_url: ""          # empty = off
  include_self: false
  debounce_seconds: 20     # 5..600; the max wait is twice this
  conversations: all       # or a list of zalo_thread_ids (digits only, like send.allowlist)
  timeout_seconds: 10      # 1..60, per POST
  max_attempts: 20         # 1..100
  max_age_hours: 24        # 1..168; also the oldest caught-up message that still notifies
```

The schema is strict (unknown keys are a config error, exit 78; `daemon --launchd` logs and exits 0 per ADR-0003).

`notify.webhook_url` usually carries its own credential (an Orca webhook URL is a capability URL: whoever has it can fire
the automation). So:

- It is read **only** from `config.yaml`, which the app already refuses to read when others can read it (mode 0600).
  There is deliberately **no** CLI flag and **no** environment variable: a flag ends up in shell history and `ps`, an
  environment variable in launchd plists, `launchctl print` output and crash reports.
- Scheme: `https://` anywhere, or `http://` only to `127.0.0.1`, `[::1]` or `localhost` (for local receivers and QA).
  Anything else, and anything that is not a URL, is refused when the config loads (exit 78). The error message never
  repeats the value.
- At load, the URL is registered with `SecretRedactionService.registerSecretUrl`; every log line and every error text
  goes through `redactText`, which replaces the full URL with `https://<host>/[REDACTED]` and its path and query alone
  with `[REDACTED]`. Keys `webhook_url` / `webhookUrl` are also in the generic key redaction.
- Wherever the URL is shown (`webhook status`, MCP `get_sync_status.webhook.url`, the startup log), it is
  `SecretRedactionService.maskUrl(url)`: scheme and host only. It is never stored in the database.
- Redirects are not followed (`redirect: "manual"`; a 3xx is a permanent failure), so the URL cannot be bounced to
  another host.

### 3. Payloads

Two events, `POST` with `content-type: application/json`, headers `user-agent: zano-relay-webhook/0.1`,
`x-zano-relay-event: <event>`, `x-zano-relay-delivery: <delivery_id>`, and since
[ADR-0005](ADR-0005-named-instances-one-account-each.md) `X-Zano-Relay-Instance: <instance>` and (when the account is
known) `X-Zano-Relay-Account: <account_zalo_uid>`.

```json
{"event":"zalo.messages","subject":"zalo:conversation:1","conversation_id":1,"zalo_thread_id":"7001000000000000101",
 "conversation_type":"user","conversation_name":"Nguyễn Văn Đạt","new_message_count":5,"first_message_id":12,
 "last_message_id":20,"last_sent_at":{"iso":"2026-12-09T17:16:27.070+07:00","epoch_ms":1796811387070},
 "mentions_self":false,"sent_at":"2026-12-09T17:16:32.427+07:00","delivery_id":"zalo.messages:1:12-20",
 "instance":"default","account_zalo_uid":"7001000000000000001"}
```

```json
{"event":"zalo.session_lost","subject":"zalo:session","reason":"kicked",
 "at":{"iso":"2026-12-09T17:16:32.534+07:00","epoch_ms":1796811392534},"delivery_id":"zalo.session_lost:1",
 "instance":"default","account_zalo_uid":"7001000000000000001"}
```

- **Source (added by [ADR-0005](ADR-0005-named-instances-one-account-each.md), additive):** `instance` is the instance
  that sent it (`default` for the setup that predates instances) and `account_zalo_uid` the Zalo uid of the account
  (`accounts.zalo_uid`), `null` when the database cannot tell (a `session_lost` before the first login, or a database
  holding several accounts). Both come last and are added when the row is POSTed, so `webhook_deliveries.payload_json`
  keeps the body as queued and rows queued before ADR-0005 carry them too. Every other field is unchanged.

- **No message content**, no sender names, no attachment URLs. `conversation_name` (a contact's or group's name) is
  personal data; it is there so a human reading the automation's run log knows which chat it is. Receivers that must not
  hold names should drop it.
- `subject` is the stable grouping key: `zalo:conversation:<conversation_id>` or `zalo:session`. For Orca, group by
  `body.conversation_id` (`subject-from=body.conversation_id`); `subject` works too.
- `conversation_id` is the local row id (use it with MCP `get_messages`); `zalo_thread_id` is Zalo's id (stable across
  databases). `first_message_id` / `last_message_id` are `messages.id` values (local ids, as `get_messages` returns).
- `delivery_id` is stable across retries (`zalo.messages:<conversation_id>:<first>-<last>`,
  `zalo.session_lost:<incident_id>`); a receiver drops duplicates by it. Delivery is at-least-once: a POST that
  succeeded but whose response was lost is sent again.
- `reason` is `no_session` (no usable session file), `login_failed` (Zalo refused the saved session),
  `duplicate_connection` (code 3000: Zalo Web opened elsewhere) or `kicked` (code 3003). Added since:
  `login_unavailable` (§7) and `listener_kicked` (§9); `kicked` is no longer opened (old rows keep it). The list may
  grow; receivers should accept reasons they do not know.

### 4. Which messages notify (the catch-up rule)

A message stored for the first time (ingest's `inserted`, after COMMIT; an update of an existing row never counts)
notifies only if all of these hold:

1. its source is `listen` (live) or `old_messages` (the listener's catch-up after a (re)connect). Never `cloud_history`
   (periodic sync, `sync`, `sync_now`), `phone_sync` or `sent` (our own MCP sends);
2. it is not the account's own message, unless `include_self: true`;
3. its conversation is in `notify.conversations` (when that is a list);
4. for a caught-up (`old_messages`) message only, all of:
   - it is younger than `max_age_hours`;
   - it is newer than the conversation's **watermark** `notified_through_at`, the newest `sent_at` already notified
     (0 before the first notification). A notification about a conversation up to time *t* points the owner at that
     conversation, where everything before *t* is on screen, so a message older than *t* is covered by it;
   - no **history** is stored in the conversation at or after its `sent_at`. History is a stored message that could not
     notify by itself: source `cloud_history`, `phone_sync` or `sent`, or the account's own message without
     `include_self`. Live and caught-up messages that could notify are never history, wherever they sit: in the open
     batch, already notified, or stored while the webhook was off. Checked against `messages` when the message
     arrives (`MessageRepository.sourcesSentSince`, `ix_messages_conversation_sent`).

   Why this exact rule (review round 2, QA L1): the earlier "newest message stored before this ingest" also counted
   live messages, so a missed message reached by catch-up after a newer live message of the same conversation had
   been stored (the usual order on reconnect) was dropped, and once that live batch was sent it never notified. Only
   history now hides an older message: what a periodic sync, phone sync or a send stored is evidence that the
   conversation was already seen or synced past that point (review finding #6), while a live message is not.

So after an outage the owner gets one coalesced notification per conversation for what genuinely arrived while the
daemon was away, and nothing for history that was already stored, filled in later, or older than `max_age_hours`.
Periodic sync never notifies.

Known gap: a group message missed during an outage that the periodic group-history sync pulls in **before** the
listener's catch-up does arrives as `cloud_history` and is never notified. Catch-up runs on every (re)connect and the
first periodic sync waits one minute, so this needs an outage that ends during a sync; accepted.

### 5. Debounce (per conversation)

Notifiable messages go into the conversation's open batch (`notification_batches`), never straight to the network. The
delivery loop (every second) closes a batch when it has been quiet for `debounce_seconds` (trailing window) **or** when
its first message is `2 × debounce_seconds` old (max wait, so a chat that never pauses still notifies). Closing the batch
writes one `webhook_deliveries` row with the count, id range, newest `sent_at` and whether any message @mentioned the
account, and moves the watermark. Batch and delivery are written in one transaction.

When the process stops (SIGTERM, launchd), open batches are closed early and delivery is tried for up to 5 s; what is
not delivered stays `pending` for the next start.

### 6. Delivery: durable outbox, retries, one owner

- Ingest only inserts into `notification_batches` inside the same process; it never waits on the network. A separate
  loop POSTs due rows one at a time (at most 20 per pass), so a slow receiver never blocks the listener. Any webhook
  error inside a hook is caught and logged; the listener carries on.
- Before sending, a row is claimed by pushing `next_attempt_at` past `timeout + 5 s` inside `BEGIN IMMEDIATE`, so two
  processes on the database never send the same row at once.
- 2xx: delivered. 408, 429, 5xx, timeout, network error: retry. Other 4xx, 1xx, 3xx: permanent failure (logged, no
  retry).
- Retry delay: `Retry-After` when the receiver sent one (seconds or HTTP date, clamped to 1 s .. 1 h); otherwise
  exponential backoff 5 s, 10 s, 20 s … capped at 15 min, with jitter (50–100 % of the step).
- A row fails after `max_attempts` attempts, or when it is still undelivered `max_age_hours` after it was created. Every
  failure is logged once with the HTTP status or the redacted error.
- Delivered, failed and cancelled rows are kept 30 days (for `webhook status`), then pruned hourly. `cancelled` is a
  session_lost notification whose incident ended before it could be sent (§7); it is not counted as a problem.
- Rows survive restarts: the next process that owns the listener delivers them once its listener has connected.
- **Only the listener owner delivers**: `daemon` (once it holds the lease) and `listen`. An MCP stdio process never
  creates the webhook, and a `daemon` that never got the lease never starts the loop and never drains at stop. The
  one exception is §7's startup path, which sends only its own `zalo.session_lost` row and nothing else.
- The loop begins at the listener's **first `connected`**, not at startup: that connect closes any open incident
  first, so an old incident's notification is cancelled instead of sent (§7).
- **Stopping is bounded.** The loop's AbortSignal reaches every POST (`AbortSignal.any` with the request timeout, and
  a race in case a fetch ignores its signal): on SIGTERM the POST in flight ends at once, its attempt is given back
  (`release`: not counted toward `max_attempts`) and no further row is claimed. The drain that follows has a
  wall-clock budget of 5 s; each POST in it is shortened to the time left, and none starts with less than 100 ms
  left. launchd's exit timeout is never reached because of the webhook.
- `notify.*` changes need a restart of the daemon; there is no reload.

### 7. Session lost: one notification per incident

- An **incident** opens when the saved session cannot be used at startup (`SessionExpiredError`: `no_session` or
  `login_failed`), when the listener closes with 3000 (`duplicate_connection`) or 3003 (`kicked`; since §9:
  `listener_kicked`, and the listener keeps running), or when the daemon's logins have not reached Zalo for too long
  (`login_unavailable`, below). Opening is a no-op
  while another incident is open, so reconnect attempts and launchd restarts do not repeat the notification. The reason
  type is `SessionLostReason` (identity/session), the one name for both kinds of loss.
- Opening queues a `zalo.session_lost` delivery in the same transaction and logs, in Vietnamese, what to do, always
  including where to log in again: the config page (`npx github:vinhmdev/zano-relay web`) first.
- The incident resolves when the listener next reports *connected* (a successful login and websocket). Resolving
  cancels a `zalo.session_lost` row still pending (status `cancelled`, "phiên đã kết nối lại trước khi gửi được"). Since
  the delivery loop only begins at that first connect, the notification of an incident that is already over is never
  sent. As a second guard, a `zalo.session_lost` row is only ever claimed while its incident is the open one; any other
  is cancelled on the way.
- **Pushing it out before the process ends.** Both at startup (the login failed; `daemon --launchd` then exits 0 and is
  not restarted, ADR-0003) and after 3000 (exit 0 too; 3003 before §9), the process pushes **only** that row:
  1. quick attempts within a 5 s wall-clock budget, at about 0, 0.5, 1.5 and 3.5 s, ignoring the normal backoff;
  2. if it is still undelivered, the process **stays** (it does not log in to Zalo and sends nothing else) and retries
     that row with the normal backoff and `Retry-After`, until it is delivered, fails (`max_attempts`, `max_age_hours`),
     is cancelled (the incident closed in another process) or SIGTERM / Ctrl+C arrives. Then it exits as before.
  The owner's fix (`make login ARGS=--force`, then `launchctl kickstart -k …` or `make daemon-install`) sends SIGTERM,
  which ends the wait at once; the row, if still pending, is then cancelled by the new process's first connect.
- **A network failure at login is not a session loss.** `ConnectSessionUseCase` classifies a failed login with the
  saved session (`identity/session/services/login_failure_service.ts`, from zca-js 2.4.0's `Zalo.loginCookie` and
  `apis/login.js`):
  - *Zalo unreachable* → `LoginUnavailableError`, exit 1, so launchd starts the daemon again; one such run opens no
    incident (but see the streak below). Signals: `TypeError: fetch failed`, or a system/undici code in the cause chain
    (`ENOTFOUND`, `EAI_AGAIN`, `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `ENETUNREACH`, `EHOSTUNREACH`, `UND_ERR_*`,
    TLS interception codes), `AbortError` / `TimeoutError`, a `SyntaxError` from a non-JSON 2xx (captive portal), or
    a last HTTP status of 408, 429 or 5xx during login (zca-js keeps only the status text in its error, so the adapter
    records the status through zca-js's `polyfill` option).
  - *Session rejected* → `SessionExpiredError` (`login_failed`), exit 2 (`--launchd`: logged, exit 0) and an incident.
    Everything else, notably `ZaloApiError("Đăng nhập thất bại")` (no login info: expired or logged-out cookies),
    `"Failed to fetch server info: <error_message>"`, `"Khởi tạo ngữ cảnh thất bại."`, `"Missing required params"`
    and HTTP 4xx other than 408/429.
  So waking from sleep before Wi-Fi is up makes the daemon exit 1 and come back a minute later, and the "stay until
  sent" wait above only happens after a genuine rejection, when the receiver is what is unreachable.
- **A streak of unreachable logins is bounded** (review round 2). A transient failure that never clears (a lasting
  429/5xx rate limit for this IP, or a non-JSON answer to `getLoginInfo` for a session Zalo no longer accepts) would
  otherwise log in every 60 s for days (about 1,440 logins a day, more rate-limit risk) with the listener down and
  nobody told. So the daemon (`DaemonModule`, `TrackLoginStreakUseCase`) keeps the streak in SQLite
  (`login_unavailable_streak`, one row, owned by identity/session, migration 0005):
  1. every run that ends in `LoginUnavailableError` adds one (a failure more than an hour after the previous one starts
     a new streak: the daemon was not retrying meanwhile);
  2. under launchd (`daemon --launchd`) the run then **waits before exiting**: 1 min, 2, 5, 10, then 15 min for every
     later run (`LoginFailureService.backoffMs`). launchd restarts a job that ran longer than `ThrottleInterval` at
     once, so this is the spacing between logins: at most 4 an hour once the streak is long. SIGTERM / Ctrl+C ends the
     wait at once. Without `--launchd` the run exits 1 at once (someone is watching);
  3. past **30 minutes since the streak's first failure or 15 runs in a row** (`LoginFailureService.shouldReport`; with
     the backoff, the 6th run, about 33 min in) the run opens an incident with reason `login_unavailable`, so the
     usual once-per-incident `zalo.session_lost` goes out. Each later run of the streak pushes that same notification
     again if it is still pending (quick attempts, then retries for as long as the run waits); it is never queued twice.
     A real session loss (`no_session`, `login_failed`, `kicked`, `duplicate_connection`) replaces an open
     `login_unavailable` incident: that one is resolved, its notification cancelled if still pending, and the new reason
     is notified, so the owner is told to log in again (the reverse never happens);
  4. a successful login ends the streak (the incident then resolves at the listener's first connect, as for any
     incident), and so does a `SessionExpiredError`: Zalo answered, and that incident takes over.
  Only the daemon counts; `listen` (run by hand) exits 1 as before. The thresholds are documented constants in
  `login_failure_service.ts`, not settings.
- With `notify.webhook_url` empty there is no incident tracking; the log lines remain.

### 8. Visibility

- CLI `webhook status [--json]` (`make webhook-status`): on/off, masked URL, counts by status (pending, delivered,
  failed, cancelled), oldest pending and next
  attempt, last delivered, last problem, open batches, open incident.
- MCP `get_sync_status` has a `webhook` object with the same, URL masked. `get_stats` counts the three tables.

### 9. Listener kicked: reconnect policy and `listener_kicked` (added 2026-12-10, additive)

Evidence (`daemon.log`, 2026-12-10): at 01:58:01Z the listener got `3003: KICKOUT_BY_WORKER` as a *disconnect* (zca-js
retries 3003 itself, so §7's "closes with 3003" path never ran). From then on every reconnect opened the socket and Zalo
closed it with 1006 within 1–2 ms. The reconnect count was reset on every `connected`, so the listener retried every
5 s, always "lần 1/20", 577 times in 48 minutes, the `max_reconnects` limit (ADR-0003 exit 3) was unreachable, and
nobody was told. Periodic sync over the HTTP API kept working: the session was fine, only the single web listener was
held by another Zalo Web session of the account.

- **Backoff** (`sync/listener/services/reconnect_policy_service.ts`): 5 s, doubling, capped at 10 min, with jitter
  (50–100 % of the step, as §6). The failure count and the backoff start over only when a connection has stayed up
  `listener.stable_seconds` (default 60, 5..3600, new config key); a connection Zalo closes sooner is one more failure.
- **Listener kicked**: code 3003 (on `disconnected` or `closed`, any reason text), or 3 connections closed with code
  **1006** within 5 s of `connected` inside a 2 min window (the observed refusal; other codes and slower drops are
  ordinary network trouble, e.g. Wi-Fi handover or waking from sleep, and get the normal backoff and limit), put the
  listener in a *kicked spell*. Once per spell it logs (ERROR) that another Zalo Web session holds
  the listener and that the owner should close it, and calls `onSessionLost("listener_kicked")`, which opens a
  `listener_kicked` incident (migration 0006 adds the value to the `CHECK` of `session_incidents`; payload, headers and
  delivery are unchanged). The listener **does not stop**: it keeps retrying with the capped backoff, without the
  `max_reconnects` limit, because exiting would only make launchd log in again and be refused again. This replaces the
  earlier 3003 behaviour (`kicked`: stop, exit 0, launchd does not restart, the owner had to restart by hand); 3000
  (`duplicate_connection`) is unchanged. The exemption holds only while reconnects still reach `connected` (the other
  client lets the socket open, then Zalo closes it): after `max_reconnects` closes in a row with no `connected` the
  session may be dead, so the spell ends (WARN line) and the normal limit applies, i.e. `gave_up`, exit 3, a launchd
  re-login and, if the session is dead, exit 2 with a `login_failed` incident replacing `listener_kicked`.
- **Logging**: one ERROR line per spell, from the listener. The webhook never logs a soft reason as "Mất phiên Zalo":
  for `listener_kicked` it only logs that the notification was queued; `login_unavailable` gets one ERROR saying the
  session may still be fine, once per incident (not once per launchd run).
- **Resolution**: a `connected` still resolves every other incident (it proves the session), but not `listener_kicked`:
  Zalo may close that connection at once. A new hook `ListenerHooks.onListenerStable` fires when a connection reaches
  `stable_seconds`; the webhook then resolves the `listener_kicked` incident and cancels its notification if it is still
  pending (same model as §7). A later kick is a new spell and a new incident.
- **Soft incidents**: `listener_kicked` and `login_unavailable` say "still retrying by itself". An open soft incident is
  replaced by an incident of any other reason (e.g. `login_failed` after a restart), never the reverse.
- **Delivery** needs no change: a kick always follows a connect, so the delivery loop is already running (§6).
- **Visibility** (§8, additive): the advice per reason lives in one place (`NotificationRuleService.sessionLostAdvice`)
  for the log, `webhook status` and MCP. `webhook status` prints a soft incident as `SỰ CỐ (chưa mất phiên, daemon tự
  thử lại)` with its advice (close the other Zalo Web; check the network), never as `MẤT PHIÊN … make login … khởi động
  lại daemon`; the JSON `session_incident` gains `is_session_lost` and `advice`.
- **Giving up** (ADR-0003 exit 3) stays as documented and is now reachable: failures in a row that are not a kicked spell
  (the socket never opens, or keeps dropping after more than 5 s but before `stable_seconds`) end the run with `gave_up`
  after `max_reconnects`. That path opens no incident (it never did); launchd restarts the daemon after ≥ 60 s. A link
  that keeps dying after ~30 s now gives up after 20 failures (about 1.5–2.5 h at the 10 min cap), where it used to
  retry forever because every `connected` reset the count (ADR-0003, Consequences).

## Alternatives considered

- **Deliver from ingest directly** (fire-and-forget fetch): blocks or races the listener, loses notifications on
  restart and gives no retry. Rejected for the outbox.
- **One POST per message**: floods the receiver on bursts and on reconnect catch-up. Rejected for per-conversation
  batches.
- **Put the webhook in `sync/listener`**: the listener would then own HTTP delivery, retry policy and three tables that
  have nothing to do with getting data in. Rejected for its own domain, wired through hooks.
- **URL from an environment variable or flag**: leaks into shell history, `ps`, plists and `launchctl print`. Rejected.
- **Message content in the payload**: the receiver can read it through MCP with the owner's consent; copying it to a
  third-party run log is not necessary. Rejected.
- **Notify on periodic sync**: would replay old group history as news after every sync. Rejected.
- **Exit on `listener_kicked`** (as 3003 used to): under launchd, exit 0 leaves the listener down until the owner
  restarts by hand, and exit non-zero logs in again every minute only to be refused. Rejected for slow retries (§9).
- **Resolve `listener_kicked` on `connected`**: every immediate drop would close and reopen the incident, sending one
  notification per reconnect. Rejected for the stable-connection hook (§9).

## Consequences

- One more domain and three tables; `make check` (structure, boundaries, knip) covers them.
- Receivers must be idempotent on `delivery_id`.
- A change to `notify.*` takes effect only after restarting the daemon
  (`launchctl kickstart -k gui/$(id -u)/local.zano-relay.daemon`).
