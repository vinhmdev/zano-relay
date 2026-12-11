# ADR-0005: Several Zalo accounts as named instances, one process and one data set each

- Status: accepted (2026-12-10); the default instance's names ("Product name", §0, §2) as set by [ADR-0006](ADR-0006-rename-to-zano-relay.md)
- Deciders: Vinh (owner), decision of 2026-12-10 ("run several Zalo accounts at once as separate instances, one per
  account, with fully separate data; do not build one daemon that holds many accounts"), via the orchestration
  coordinator (task "named instances"); owner decision of 2026-12-10 to rename the product to
  **Zano-relay** (machine name `zano-relay`), applied here to every new name (§0).
- Related: [ADR-0002](ADR-0002-single-listener-daemon.md) (one listener owner),
  [ADR-0003](ADR-0003-per-user-data-dir-and-daemon-exit-codes.md) (data dir precedence, exit codes, launchd),
  [ADR-0004](ADR-0004-webhook-notifications.md) (webhook payload), [glossary](../glossary.md),
  [domain-map](../domain-map.md), launchd templates in [docs/launchd/](../launchd/)

## Product name

This ADR calls the product **Zano-relay** (machine name `zano-relay`). The names of the default instance (package and
bin, launchd label, folders, variables, database file, headers, MCP server name) are set by
[ADR-0006](ADR-0006-rename-to-zano-relay.md); this ADR uses them throughout.

## Context

The owner wants to archive and serve more than one Zalo account on the same Mac (a personal and a work account), each
with its own MCP endpoint and its own webhook automation. Today everything assumes one account: one config file, one
data dir (`~/.local/share/zano-relay`), one launchd job (`local.zano-relay.daemon`), one HTTP port (8765). That
setup is live 24/7 and must keep working with no re-login, no data move and no file migration.

Zalo allows one web listener per account (ADR-0002), and the listener lease, the pacing slots, the sync state, the
webhook outbox and the session incidents all live in the account's SQLite database.

## Decisions

### 0. Everything new uses the new name

Named instances did not exist before, so nothing of theirs has to keep an old name. Every name this ADR adds uses
`zano-relay`, so no name has to be renamed twice:

- launchd label `local.zano-relay.<n>` and template `docs/launchd/local.zano-relay.instance.plist`;
- config `~/.config/zano-relay/instances/<n>/config.yaml`, data `~/.local/share/zano-relay/instances/<n>`, logs
  `~/Library/Logs/zano-relay/instances/<n>/daemon.log`;
- environment variable `ZANO_RELAY_INSTANCE`;
- webhook headers `X-Zano-Relay-Instance` and `X-Zano-Relay-Account`.

The **default instance** keeps its names and values (ADR-0006), and tests pin them. Every data dir, named or not,
holds `zano-relay.db`: the file name is set by the data-path code that every instance shares.

### 1. One instance = one account = one process = one data set

An **instance** is a named, fully separate copy of today's setup: its own config file, data dir (database,
`session.json`, QR, media), launchd job and label, log dir, HTTP MCP port and webhook URL. Each instance runs its own
`daemon` process, exactly as today's daemon runs; nothing is shared at runtime. Listener lease, pacing, sync state and
the webhook outbox are per database, so they are per instance without further work.

The instance is chosen by `--instance <name>` > `$ZANO_RELAY_INSTANCE` > the **default instance**. Make targets take
`NAME=<name>`; an empty `NAME` falls back to `$ZANO_RELAY_INSTANCE`, the same order as the CLI, and a `NAME` that differs
from a set `$ZANO_RELAY_INSTANCE` stops make. Make never passes the variable on to recipes (`unexport`) and gives the
CLI an explicit `--instance`, so the launchd label, the plist and the CLI inside one recipe always name the same
instance (an env-only `ZANO_RELAY_INSTANCE=work make daemon-uninstall` once removed the default instance's job).
`PORT=` is checked against the CLI's range and message (1024–65535). Names match `^[a-z0-9][a-z0-9-]{0,30}$`; `default` selects the default instance; `daemon` is reserved for the
default instance's launchd job (`local.zano-relay.daemon`, which a named instance `daemon` would take). A bad name is a config error (exit 78), and the Makefile stops
before any recipe runs.

### 2. Layout

| | Default instance (no name, or `default`) | Named instance `<n>` |
|---|---|---|
| Config file | `~/.config/zano-relay/config.yaml` | `~/.config/zano-relay/instances/<n>/config.yaml` |
| Data dir default | `~/.local/share/zano-relay` | `~/.local/share/zano-relay/instances/<n>` |
| launchd label | `local.zano-relay.daemon` | `local.zano-relay.<n>` |
| launchd template | `docs/launchd/local.zano-relay.daemon.plist` | `docs/launchd/local.zano-relay.instance.plist` (adds `--instance <n>`) |
| Installed plist | `~/Library/LaunchAgents/local.zano-relay.daemon.plist` | `~/Library/LaunchAgents/local.zano-relay.<n>.plist` |
| Log | `~/Library/Logs/zano-relay/daemon.log` | `~/Library/Logs/zano-relay/instances/<n>/daemon.log` |
| HTTP port | `http.port`, default 8765 | `http.port` written by `instance create` (first free from 8766) |
| Data-dir marker | none (absence = default) | `<data-dir>/instance.json` naming `<n>` |

The existing precedence rules hold inside every instance: `--config` > `$ZANO_RELAY_CONFIG` > the instance's config
file; `--data-dir` > `$ZANO_RELAY_DATA_DIR` > `data_dir` in config > the instance's default data dir;
`--port` > `$ZANO_RELAY_HTTP_PORT` > `http.port` > 8765.

**Why `instances/<n>/config.yaml` and not `<n>.yaml`:** a flat `<n>.yaml` would mix instance files with anything else
the owner keeps in that folder, and it would sit next to the default's `config.yaml` (an
instance called `config` would *be* the default's file). A folder per instance mirrors the data dir layout
(`…/share/zano-relay/instances/<n>`), keeps the file name `config.yaml` everywhere (the docs and the example config
apply unchanged), and gives each instance one place to grow. The cost is one more folder level; it is created 0700.

Config, data and logs each use the same `zano-relay/instances/<n>` shape: the default instance lives at the root of
`zano-relay/` and the named ones under `instances/`, without a clash, and the marker check (§3) stops either side from
using the other's files.

Tests pin every default value above (`instance_config_test`, `app_config_test`), the default plist template, the
default example config text (byte-identical) and the default `make daemon-install` / `daemon-uninstall` commands.

### 3. Two instances never share a data dir, a media dir or a port

- **A named instance must exist** (`CliContextAdapter.resolveContext`, before every check below): without an explicit
  `--config` / `$ZANO_RELAY_CONFIG`, a named instance whose config file is missing is a ConfigError (exit 78) that
  points to `instance create`, and nothing is created. Otherwise a typo (`make stats NAME=cong-vec`) or a stray
  `$ZANO_RELAY_INSTANCE` would run on defaults and the marker step would create a new instance on the default port.
  `instance create` is the only way to make one.

- **Data-dir marker** (`InstanceRegistryAdapter.claimDataDir`, run in `CliContextAdapter.resolveContext`, so by every
  command that uses a data dir, before anything opens it): a marker naming another instance is refused (exit 78). Without a marker, the default instance proceeds as
  before and **writes nothing** (its data dir predates instances, and no new file appears in the live setup); a named
  instance refuses a dir that already holds a database or a session (the default instance's, or one made by hand), and
  otherwise creates the dir (0700) and writes its marker (0600) with an exclusive create
  (temp file hard-linked into place: it never overwrites, and two processes claiming one fresh dir cannot both win; the
  loser re-reads the marker and is refused). So a stray `$ZANO_RELAY_DATA_DIR`, `--data-dir` or
  copied config can never make two accounts write into one database.
- **Config-level check across known instances** (`InstanceRegistryAdapter.assertNoClash`, same place, just before the
  marker): known instances are `default` plus every valid folder name under `~/.config/zano-relay/instances/` and
  `~/.local/share/zano-relay/instances/`, each resolved from its own config file only (no flags, no env: as launchd
  runs it). Unreadable configs of other instances are skipped. The rule is that **a mistake in one instance's config
  never stops the instance it points at**: only the instance in the wrong place is refused (ConfigError, exit 78; under
  `--launchd` logged, exit 0, ADR-0003), the other one gets a warning naming the config file to fix (by path).
  - *Same data dir:* the instance the dir's marker names owns it (a dir without a marker belongs to the default
    instance, whose data dir predates markers); any other instance on it is refused, the owner warns.
  - *Nested or overlapping folders* (a data dir inside or around another instance's data dir or media dir, a media
    dir inside another's data dir, two overlapping media dirs; `media.dir` / `$ZANO_RELAY_MEDIA_DIR` can point
    outside the data dir): each folder has a rank. The default instance's folders rank first, then a named instance's
    data dir where `instance create` put it (`~/.local/share/zano-relay/instances/<n>`) and a media dir inside it, then
    any folder a config points elsewhere. The lower-ranked instance is refused and the other warns; two folders set by
    hand (equal rank) are both refused. A data dir inside the default's media dir, inside another instance's data dir
    (`qa1/sub`, `qa1/media`) or around it is a data-dir clash; a media dir in another's folders is a media-dir clash.
    Without this, such an instance would put its database, session and downloads inside another account's folders.
  - *Same HTTP port* (checked for `daemon` and `mcp --http` when HTTP is on, and only against instances that have HTTP
    enabled: a port in a config with `http.enabled: false` blocks nobody). On the **default instance's** port, the
    named instance is refused (exit 78, told to change `http.port` in its own config file): both launchd jobs start at
    login, and a named instance that binds first would keep the live account's daemon failing its bind check every
    minute. Between two named instances config cannot tell which one is right, so both warn, naming the other's config
    file; whoever binds first keeps running and the bind check below refuses the other (exit 1, launchd retries a
    minute later, without a Zalo login). `instance create` never hands out a port another instance has configured,
    enabled or not.
  - The **default instance is never refused** here: it runs the owner's 24/7 daemon, so every clash is a warning there;
    its data stays protected by the marker and its port by the bind check.
- **Bind check** (`McpModule.assertHttpPortFree`): when HTTP is on, `daemon` probes the port after the lease preflight
  (a daemon of the same instance still running holds both; the waiting one keeps waiting) and before the Zalo login;
  `mcp --http` probes it before opening the database. A port someone listens on is `HttpPortInUseError`, **exit 1**:
  the cause may be transient (another program), launchd tries again a minute later, and since the check comes first,
  those retries never log in to Zalo. A lost race at the real bind raises the same error.

### 4. Commands

- `zano-relay instances [--json]` (`make instances`): every known instance with config path, data dir, marker, HTTP
  port and on/off, launchd label and state (`launchctl print`, read-only), logged in (session file: real, fake, missing,
  broken; never its content) and the account's Zalo uid from its database (opened read-only, never created or migrated).
- `zano-relay instance create <name> [--port N] [--force]` (`make instance-create NAME=x [PORT=N]`): writes the
  data dir with its marker and the commented example config (0600: `data_dir`, a unique `http.port`, a fresh token, HTTP
  off, sending off, webhook off). No login. Refuses an invalid/reserved name, `default`, an existing config without
  `--force`, a port another known instance has configured, and a port something listens on. `init-config --instance x`
  points to it.
- `zano-relay --instance x instance status [--json]` (`make status NAME=x`): the same for one instance, plus its log.
  An instance that was never created is refused (exit 78, nothing printed), like every other command.
- Every other command and make target works per instance (`make login NAME=x`, `make stats NAME=x`,
  `make webhook-status NAME=x`, `make daemon-install NAME=x`, `make daemon-uninstall NAME=x`, `make qa-daemon NAME=qa1`).
  `daemon-install NAME=x` requires the instance's config file (run `instance-create` first).

The commands live in `src/bootstrap/instance_module.ts`: they compose shared config, core adapters (launchd, port probe,
read-only SQLite) and identity (session state, account), which is bootstrap's job (like `init-config`, KV-07).

### 5. Agents target an instance

stdio: add `"--instance", "<n>"` before `"mcp"` in the client's `args`. HTTP: the instance's own port
(`http://127.0.0.1:<http.port>/mcp`) with its own token. Exact snippets are in docs/development.md ("Nhiều tài khoản Zalo").

### 6. Webhook names its source (additive to ADR-0004 §3)

Every POST body gets two more fields, after the existing ones: `instance` (the instance name, `default` for the default
instance) and `account_zalo_uid` (`accounts.zalo_uid` of the delivery's account; `null` when the row names no account,
e.g. a `session_lost` before the first login). Headers `X-Zano-Relay-Instance` (always) and `X-Zano-Relay-Account`
(when known) repeat them. They are added when the row is POSTed (`NotificationRuleService.sentBody`), not stored in
`payload_json`, so rows queued before this change carry them too. No existing field changes; receivers that ignore
unknown keys are unaffected. Each instance has its own `notify.webhook_url` (the same URL may serve several instances:
group or route by `instance`).

## Alternatives considered

- **One daemon holding several accounts** (one process, N zca-js clients, N listeners, one HTTP server): one crash or
  bad deploy takes every account down; every table, tool and lease would need an account dimension it does not have
  today (most tools assume "the" account); per-account restart, logs and login would need new machinery; the owner
  rejected it explicitly. Rejected.
- **One database with an account column everywhere**: the schema already scopes rows by `account_id`, but leases,
  pacing, the outbox and incidents assume one account per file, and a mistake leaks one account's data into another's
  tools. Rejected for physically separate data.
- **Flat config files `~/.config/zano-relay/<n>.yaml`**: see §2 (mixed folder, later name collision with `config.yaml`).
- **Moving the default instance into `instances/default/`**: would need a data move, a new plist and a re-login risk
  on the live daemon. Rejected; the default stays at the root.
- **A marker in the default data dir too**: would add a file to the live setup for no gain (absence already means
  "default", and named instances refuse unmarked data). Rejected.
- **Port clash as exit 78 under launchd**: would leave a daemon down for good when another program held the port
  briefly. Exit 1 retries without logging in. Chosen.

## Consequences

- Adding an account is: `make instance-create NAME=x`, `make login NAME=x` (QR with that account's phone),
  `make daemon-install NAME=x`, set `notify.webhook_url` in its config, `make status NAME=x`.
- The default instance behaves exactly as before; new: on every command it reads the configs of named instances (if
  any) for the clash check, and its webhook POSTs carry `instance: "default"` and the account uid.
- `instances` reads other instances' session files and databases read-only; nothing it does logs in, starts or stops.
- Tests: name validation and layout (`instance_config_test`), default pins and precedence (`app_config_test`), marker
  and clash rules (`instance_registry_adapter_test`), port probe and launchd parsing (core tests), webhook body and
  headers (`webhook_http_adapter_test`, `notification_rule_service_test`, `run_webhook_usecase_test`), and two named
  instances running side by side with separate databases, sessions, leases, markers and ports, plus port and data-dir
  clashes refused before any login, and the Makefile per instance (`instance_module_test`).
