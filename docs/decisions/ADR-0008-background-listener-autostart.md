# ADR-0008: The background listener starts by itself after a QR login and only logout stops it

- Status: **accepted**, built 2026-12-10.
- Date: 2026-12-10
- Deciders: Vinh (owner), 2026-12-10: "về việc listen tin nhắn mới thì em cho thêm 1 nút trên ui web, nó sẽ chạy ngầm,
  users sẽ không ngắt được (nó nên bật tự động từ khi login)". Written by the worker that built it.
- Related: [ADR-0002](ADR-0002-single-listener-daemon.md) (the daemon is the one listener owner, `listener_leases`),
  [ADR-0003](ADR-0003-per-user-data-dir-and-daemon-exit-codes.md) (`daemon --launchd` exit codes; amended below),
  [ADR-0005](ADR-0005-named-instances-one-account-each.md) (one label per instance),
  [ADR-0007](ADR-0007-local-config-ui-and-send-policy.md) (§5 phone sync requests, §11 login, §17 whose job a label is).

## Context

Until now an end user who logged in on the config page still had to run `daemon` in a terminal (stopped by Ctrl+C) or
`make daemon-install` from a clone to receive new messages. The owner wants listening to start by itself after login,
keep running in the background, and not be something the user can switch off. Two facts shape how:

1. Users run Zano-relay through `npx github:vinhmdev/zano-relay`. The package then lives in the npx cache
   (`~/.npm/_npx/<hash>/node_modules/zano-relay`), which `npm cache clean` or a new version removes. A LaunchAgent that
   points there breaks silently.
2. A LaunchAgent running nvm's node on files under `~/Desktop` (also `~/Documents`, `~/Downloads`) hangs in `open()`:
   macOS privacy protection (TCC) waits for a permission prompt a background job can never show. Developers' clones
   often sit there.

## Decision

1. **Install on login.** Right after a QR login on the page succeeds, the server installs the instance's daemon as a
   LaunchAgent with the existing label (`local.zano-relay.daemon`, `local.zano-relay.<name>`) and bootstraps it.
   `RunAtLoad` starts it at every macOS login; `KeepAlive` (`SuccessfulExit = false`, `ThrottleInterval` 60) restarts
   it after a failure. The job does not depend on the `web` process. A failure to install never fails the login; the
   card shows it with **Bật lại**. CLI `login` does not install (it has no page to show the result).
2. **Stable install location: a runtime copy.** The plist never runs the npx cache or a clone. The package is copied to
   `~/Library/Application Support/zano-relay/runtime/<version>-<first 12 hex of sha256>/`: the `package.json#files`
   entries, `package.json`, and the runtime dependency closure (dependencies, plus optional and peer ones when present)
   at the same relative `node_modules` paths, symlinks dereferenced. The hash covers the published files and every
   dependency's name and version, so a changed build gets a new directory and a running job's copy is never rewritten.
   The copy is built in a temp directory and renamed into place (a `.complete` marker); about 45 MB, 2 s the first
   time, then reused. ProgramArguments are `<absolute node of web> <copy>/dist/cli.js --instance <name>
   [--config …] [--data-dir …] daemon --launchd`, with `--config`/`--data-dir` added only when needed for the job to
   be this instance's own by the ADR-0007 §17 rule (checked with `LaunchdJobConfig.isJobFor` before writing).
   `WorkingDirectory` is the copy; `PATH` is node's directory plus the system paths; log `~/Library/Logs/zano-relay/…`.
   - Why there: `~/Library/Application Support` is the per-user place for app data, outside TCC-protected folders,
     not cleaned by npm, and per user like the rest of the install.
   - Rejected: pointing at the npx cache (breaks on cache clean), `npm install -g` (needs a writable global prefix,
     changes the user's PATH), a bundled single file (needs a bundler in the build and still the native-free deps).
3. **TCC guard.** Before installing, node, the config file, the data dir and the media dir are resolved (realpath) and
   refused if inside `~/Desktop`, `~/Documents` or `~/Downloads`, with a message saying what to move.
4. **Upgrades.** On `web` start, every loaded job whose plist runs a runtime copy that is not the current build's, or
   whose node no longer exists, is reinstalled from the current build and node. Since 2026-12-15 an instance whose
   database still lacks migrations of this build is skipped: its listener moves when the owner presses **Nâng cấp**
   (ADR-0007, "Upgrade on request"). Jobs installed by
   `make daemon-install` (they run a clone's `dist/cli.js`) are left alone until the next QR login on the page, which
   replaces them. A `web` that runs from a git checkout (a `.git` beside `package.json`) refreshes nothing unless
   `ZANO_RELAY_DEV_REFRESH=1`, so a developer's work build never takes over the listener by itself; a QR login or
   **Bật lại** from a checkout still installs that build (QA). Copies no `local.zano-relay.*` plist runs are deleted
   after each install or removal. Making a copy and writing the plist that runs it, and pruning, happen under
   `runtime/.lock` across processes (taken over when its process is gone or after 5 min); an interrupted copy
   (`.<id>.tmp-<pid>`) younger than 5 min is never pruned.
5. **No off switch.** The page shows a **Nghe tin mới** card (`GET /instances/{i}/daemon`, `DaemonListenerStatus`):
   `listening` with the time of the last `source = 'listen'` message, or `starting`, `waiting`, `stopped`,
   `not_installed`, `needs_login`, `label_used_elsewhere`, `unknown`, `unsupported`. It reads launchd (`launchctl
   print`: pid, last exit code), the lease and its heartbeat, the session check and the login-failure streak, never a
   flag kept in memory. In `stopped` and `not_installed` it offers **Bật lại** (`POST …/daemon/install`). There is no
   stop or disable route or button.
6. **Kill restarts it (amends ADR-0003).** Under `--launchd`, a stop by SIGTERM or SIGINT now exits **143** instead of
   0, so launchd restarts the daemon after `kill` or Activity Monitor. `launchctl bootout` unloads the job before
   sending SIGTERM, so logout, reinstall and `make daemon-uninstall` still stop it for good. Exit 0 keeps its other
   meanings (config error, no session, code 3000).
7. **Only logout stops it.** Đăng xuất on the page (`POST /instances/{i}/logout`) or CLI `logout` takes the login lock,
   boots out and deletes the plist when the job is this instance's own, then deletes `session.json` with no copy.
   If launchd still has the job 30 s after `bootout` (10 s until 2026-12-15; why 30: ADR-0007, "Upgrade on request"), nothing is deleted (plist, copy and `session.json` stay), the
   page answers 409 `busy` and the CLI exits 1: a daemon still running could write `session.json` again. A reinstall
   (Bật lại, a new login) in that state is refused rather than loading a second job. The
   database, config and logs stay (removing them on purpose is `delete-data`, §10). A job that is not this instance's is left alone
   and the result says so. Developers have `uninstall`: every openable instance's own job and every runtime copy
   removed, sessions and data kept (documented in `docs/development.md`, not the README).
8. **One listener per session.** Unchanged: the daemon takes the `listener_leases` row; a second daemon waits. CLI
   `sync --phone-sync` while the daemon holds the lease now runs its cloud part locally and queues the phone part in
   `phone_sync_requests` for the daemon (as the page does), waiting for the result, instead of being refused.
9. **Instances.** One LaunchAgent and one runtime-copy reference per instance; every instance of one build shares the
   copy.
10. **Deleting data (owner decision 2026-12-11).** Đăng xuất keeps the data. CLI `delete-data [--yes]` deletes one
    instance's data for good: refused (nothing deleted, never a bootout) while the instance's own job is loaded or
    unreadable, a listener holds its lease, a terminal `sync` / `daemon` / `listen` has a live run in `sync_runs`, or a
    QR login holds `login.lock`, with advice to Đăng xuất on the page
    first. With `--yes`, under the login lock, it removes the database (+ `-wal`/`-shm`), the session files, `qr.png`,
    leftover `session-backup-*.json`, the media folder inside the data dir, the instance's own unloaded plist and its
    runtime copy when no other plist runs it. Config, marker, logs and other instances stay. Nothing is backed up:
    QR logins no longer copy the old session either; the new `session.json` is written only once the login succeeded.
    Saving refreshed cookies (daemon, `listen`, `sync`) only replaces an existing `session.json`; only a finished QR
    login creates one, so nothing brings a deleted session back. A media folder that is, contains or sits in another
    instance's folder is never deleted.

## Consequences

- An npx user gets a listener that survives page close, Ctrl+C on `web`, killing `web`, reboot and macOS re-login,
  with no terminal left open.
- About 45 MB per installed build under `~/Library/Application Support/zano-relay/runtime`; old builds are pruned.
- Opening the page with an older npx version downgrades the jobs it installed to that version (the copy follows the
  `web` that runs). Acceptable: the database migrations are additive (see development.md).
- The first QR login on the page replaces a `make daemon-install` job of the same instance with the runtime-copy one.
- Only macOS; elsewhere the card says `unsupported` and nothing is installed.
