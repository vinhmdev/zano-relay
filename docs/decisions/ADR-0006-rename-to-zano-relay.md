# ADR-0006: The product is Zano-relay (machine name `zano-relay`)

- Status: accepted (2026-12-10); the one-time move from the former name is finished and its code removed (2026-12-10)
- Deciders: Vinh (owner), decision of 2026-12-10: product name **Zano-relay** (read "Gia nô relay"), machine name
  `zano-relay` everywhere.
- Refines: the naming parts of [ADR-0002](ADR-0002-single-listener-daemon.md),
  [ADR-0003](ADR-0003-per-user-data-dir-and-daemon-exit-codes.md) (default paths, launchd label, variable names),
  [ADR-0004](ADR-0004-webhook-notifications.md) (header and user-agent names) and
  [ADR-0005](ADR-0005-named-instances-one-account-each.md) (the default instance's names). Their rules stand unchanged.
- Related: [glossary](../glossary.md), [domain-map](../domain-map.md), [known-violations](../known-violations.md)
  (KV-01), launchd templates in [docs/launchd/](../launchd/)

## Context

The project was formerly called personal-zalo. Before it was published, the owner chose one product name for every
surface: package, CLI, MCP server, folders, launchd labels, environment variables and webhook headers. The only
existing install was moved by a start-time migration that ran once; with that done, the transition code (old
environment variable names, a second bin, old webhook headers, the folder and database moves) was removed so that only
one name remains.

## Decisions

### 1. Every name is Zano-relay's

| What | Name |
|---|---|
| npm package, CLI bin, commander program name | `zano-relay` |
| MCP server name | `zano-relay` |
| default config | `~/.config/zano-relay/config.yaml` |
| default data dir | `~/.local/share/zano-relay` |
| database file (every data dir) | `zano-relay.db` (+ `-wal`, `-shm`) |
| default launchd label / template | `local.zano-relay.daemon`, `docs/launchd/local.zano-relay.daemon.plist` |
| default log dir | `~/Library/Logs/zano-relay` |
| environment | `ZANO_RELAY_CONFIG`, `_DATA_DIR`, `_MEDIA_DIR`, `_HTTP_PORT`, `_HTTP_TOKEN`, `_DELAY_MS`, `_INSTANCE` |
| webhook headers | `x-zano-relay-event`, `x-zano-relay-delivery`, `x-zano-relay-instance`, `x-zano-relay-account` |
| webhook / download user-agent, phone-sync device name | `zano-relay-webhook/0.1`, `zano-relay` |

The names live in one place, `src/shared/config/product_name_config.ts` (`MACHINE_NAME`, `ProductNameConfig.envName`,
`ProductNameConfig.readEnv`).

### 2. Layout of the default and the named instances

Named instances keep the names ADR-0005 gave them (`~/.config/zano-relay/instances/<n>`,
`~/.local/share/zano-relay/instances/<n>`, `local.zano-relay.<n>`, `~/Library/Logs/zano-relay/instances/<n>`). The
default instance lives at the root of those folders. The default's **standard** data dir therefore contains the
named instances' tree `instances/`: the clash check (`InstanceRegistryAdapter.findClashes`) treats that nesting as the
layout, not as a clash, as long as the default uses its standard data dir. The name `daemon` stays reserved: it is the
default instance's label suffix.

### 3. Low findings fixed with the rename (multi-account QA)

- **E1**: two instances whose data dirs are both set by hand (equal rank) and nest: the instance whose own marker is in
  the outer folder keeps running with a warning naming the nested one's config; the nested one is refused. Without
  that marker both are still refused.
- **E2**: the default instance's data dir inside a named instance's data dir that the named instance's marker owns:
  the default is the misplaced one. It is still never refused, but its warning now points at its own config; the named
  instance is not refused and is told the default only gets a warning.
- The default instance's warning in a port clash now says the other instance is refused (the default keeps its port),
  not "whoever binds first".
- `instances` / `instance status` open a database nobody has open as `immutable` (read the file alone), so they no
  longer leave `-wal` / `-shm` behind; with those files present (a process has it open) they read through them.

## Alternatives considered

- **Keep reading the former names for a deprecation period**: useful while an install still used them; the only
  install has moved, and a public repository should carry one name. Rejected once the move was done.

## Consequences

- One name everywhere: no aliases, no fallbacks, no start-time moves.
- The comments of `migrations/0001` (line 1) and `0003` (line 13) were reworded to the new name. Migrations are
  checksummed, so `MigrationAdapter` lists the two earlier sha256 values (`SUPERSEDED_CHECKSUMS`, versions 1 and 3
  only) and accepts them as equal to the current ones; the stored row is not rewritten, so an older build can still
  open the same database. Any other difference is refused as before (`migration_adapter_test`).
- Tests: `product_name_config_test` and `app_config_test` (environment names), `data_path_config_test` (file names),
  `instance_registry_adapter_test` (layout nesting, E1, E2, port message), `instance_module_test` (make targets,
  `-wal`/`-shm` not left behind), `webhook_http_adapter_test` (only `x-zano-relay-*` headers), `cli_module_test`
  (`--help` needs no config, data dir or network).
