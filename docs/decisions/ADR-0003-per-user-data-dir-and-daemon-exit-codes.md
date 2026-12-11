# ADR-0003: Per-user data dir, and exit codes the daemon can live with under launchd

- Status: accepted (2026-12-09); paths, label and variable names superseded by [ADR-0006](ADR-0006-rename-to-zano-relay.md) (the rules stand); a stop by SIGTERM/SIGINT under `--launchd` exits 143, not 0, since [ADR-0008](ADR-0008-background-listener-autostart.md) §6
- Deciders: Vinh (owner), via the orchestration coordinator (message "Change to review important 4: per-user default
  data dir") and the fix round 1 review/QA findings (QA D1, D2, D9).
- Related: [ADR-0002](ADR-0002-single-listener-daemon.md), [glossary](../glossary.md), [database](../database.md),
  [launchd plist](../launchd/local.zano-relay.daemon.plist) (renamed by ADR-0006)

## Context

Until now the data dir defaulted to `./data`, relative to the working directory. The same person running `make sync`
in the repo, `zano-relay mcp` from an agent (whose working directory is the agent's project), and the launchd daemon
(whose `WorkingDirectory` is set by the plist) could end up with three different databases and three `session.json`
files without noticing. An agent would then read an empty archive, or log in again and take the listener from the
daemon.

launchd runs the daemon with `KeepAlive { SuccessfulExit = false }`: any non-zero exit means "start me again", no more
often than every `ThrottleInterval` (60 s). Before this change the daemon exited non-zero for problems a restart cannot
fix: a broken config, a missing `http.token`, a dead session, or another process holding the listener. launchd then
restarted it every minute forever, and with a held listener each restart logged in to Zalo before finding out (QA D2).
With HTTP on and no token, the daemon also logged in before refusing to start (QA D1).

`make daemon-install` ran `launchctl bootout … || true` to make reinstalling idempotent, which also hid real failures
(QA D9).

## Decisions

### 1. One per-user data dir

The default data dir is `~/.local/share/zano-relay` (XDG data home layout, created with mode `0700`) for every
command: `login`, `sync`, `listen`, `search`, `export`, `stats`, `mcp`, `daemon`, `db:*`.

Precedence, highest first:

1. `--data-dir <dir>`
2. `ZANO_RELAY_DATA_DIR`
3. `data_dir` in `config.yaml`
4. the default above

- `init-config` writes `data_dir` as an explicit absolute path (the resolved value of 1, 2 or 4), so the file says where
  the data is.
- The Makefile's `DATA_DIR=` still overrides (it passes `--data-dir`).
- `make dry-run`, `make qa-daemon` and the tests always use temporary dirs, never the user's data.
- **No migration.** When the default is in use and the working directory has a `./data` folder, the command prints one
  stderr line saying where data now lives and how to keep using the old folder (`--data-dir ./data` or `data_dir`).
  Moving or copying data is the owner's choice.

### 2. Exit codes

| Code | Meaning | Who returns it |
|---|---|---|
| 0 | Stopped on purpose (signal), or yielded the listener to Zalo Web opened elsewhere | `listen`, `daemon`, `mcp` |
| 1 | Anything else (network, unexpected error); a restart may help | every command |
| 2 | Session missing, expired, or written by a fake client (`"fake": true` or its dummy values; refused before zca-js loads): run `login` again | every command that connects |
| 3 | The listener gave up after repeated reconnect failures (`max_reconnects` in a row without a connection that stayed up `listener.stable_seconds`; never while another Zalo Web holds the listener, ADR-0004 §9) | `listen`, `daemon` |
| 4 | Another live process holds the account's listener lease | `listen`, `daemon` (without `--launchd`) |
| 78 | Config error (`ConfigError`, `HttpConfigError`), `EX_CONFIG` from sysexits | every command |

`CliModule.exitCodeFor(err)` maps errors to 78 / 2 / 1 in one place.

### 3. Check what can be checked before logging in

`listen` and `daemon` check, in this order, before `connect()` (the Zalo login):

1. the config, and for HTTP the token and bind address (`McpModule.validateHttpConfig`), so HTTP without a token is a
   78 with no login (QA D1);
2. that the daemon has something to do (listener, periodic sync or HTTP), else a `ConfigError`;
3. the listener lease (`CheckListenerFreeUseCase`, read-only): a live lease held by another process means exit 4, with
   no login (QA D2).

The lease is still taken atomically after login; the preflight only avoids logging in when the answer is already known.

### 4. `daemon --launchd`

(Waiting on a held lease ends within a second of SIGTERM/SIGINT: the poll sleep is aborted by the stop signal, so
`launchctl bootout` and `kickstart -k` do not stall; QA round 2, N1.)

The plist runs `daemon --launchd`. Under that flag:

- a config error (78) or a session error (2) is logged (redacted) together with how to restart once fixed (`make
  daemon-install` or `launchctl kickstart -k`), and the process **exits 0**, so launchd does not restart it in a loop;
- a held listener lease makes the daemon **wait**: it re-reads `listener_leases` every 15 s, without logging in, and
  starts once the lease is free or stale (QA D2);
- 1 and 3 stay non-zero, so launchd restarts the daemon after at least 60 s; those can heal by themselves.

Run by hand (`make daemon`, no flag), the daemon keeps the codes of the table above, like `listen`.

### 5. `make daemon-install` boots out only what is loaded

`daemon-install` runs `launchctl bootout` only when `launchctl print gui/<uid>/local.zano-relay.daemon` succeeds, and
lets a failing bootout fail the target. No `|| true` (QA D9).

## Consequences

- Every entry point (CLI in any directory, agents, launchd) finds the same database and session with no setup.
- People who used `./data` see a one-line hint and keep their data where it is until they choose to move it or point
  `data_dir` at it.
- A daemon stopped by a config or session problem under launchd stays stopped until the owner fixes it and restarts
  it; the log says so. This trades automatic recovery for not hammering Zalo with logins every minute.
- **Changed 2026-12-10 (ADR-0004 §9):** a connection that drops after 5–59 s (before `listener.stable_seconds`) now
  counts toward `max_reconnects`; before, every `connected` reset the count. A link that keeps dying after ~30 s gives
  up with exit 3 after 20 failures in a row, which with the backoff capped at 10 min takes about 1.5–2.5 h; launchd then
  starts the daemon again and it logs in again. A kicked spell (another Zalo Web holds the listener) is exempt from the
  limit only while its reconnects still reach `connected`; `max_reconnects` closes in a row that never do end the
  exemption, so exit 3 (and, after the launchd restart, exit 2 for a dead session) stays reachable.
- A daemon that waits on a held lease logs one warning when it starts waiting and one line when it continues;
  `get_sync_status` shows the holder (`listener_lease`).
- Tests cover the precedence and hint (`app_config_test`, `cli_module_test`), exit 4 and 78 before any login
  (`cli_module_test`, `daemon_module_test`), the launchd mapping (`cli_module_test`) and the lease wait
  (`daemon_module_test`).
