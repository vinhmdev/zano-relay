# ADR-0001: Adopt the structure and naming constitution

- Status: accepted (2026-12-09)
- Deciders: Vinh (owner), via the orchestration coordinator. The proposal was approved as written, with `undo_message` kept as the tool name.
- Related: [glossary](../glossary.md), [domain map](../domain-map.md), [known violations](../known-violations.md)

## Context

Zano-relay started as a small CLI with grab-bag folders: `util/`, `services/`, `repositories/`, `mappers/`, `zalo/`, `db/`.
The next feature is an MCP server. It adds write tools (send, react, undo), media downloads, a config file and listener ownership,
which roughly doubles the code. Without a fixed layout, that work would land in `services/` and `util/`, and table ownership
(for example, who may write `messages`) would stay implicit.

The constitution (`STRUCTURE_AND_NAMING_CONSTITUTION.md`) gives a fixed skeleton, role suffixes and import directions.
This ADR records how it applies here and every local choice it leaves open. The restructure keeps behaviour unchanged:
the same 90 tests with the same assertions, the same CLI and the same Makefile targets.

## Decisions

### 1. Casing lock (TypeScript)

| Category | Convention | Example | Why |
|---|---|---|---|
| Directories | `snake_case` | `account_sync/`, `zalo_events/` | Matches the constitution's role-suffix examples, and reads the same as the table names. |
| Files | `snake_case.ts` with a role suffix | `contact_repository.ts` | The same reason; on case-insensitive macOS it also avoids `Foo.ts` and `foo.ts` colliding. |
| Types, classes, namespace objects | `PascalCase` | `ContactRepository`, `TimeService` | TypeScript idiom. |
| Functions, variables, fields | `camelCase` | `upsertContact`, `accountId` | TypeScript idiom. SQL columns stay `snake_case`. |
| Constants | `UPPER_SNAKE_CASE` | `RUN_STALE_MS`, `ACCOUNT_OWNED_TABLES` | TypeScript idiom; units in the name (`_MS`). |
| MCP tool names | `snake_case` `<verb>_<noun>` | `get_messages`, `undo_message` | MCP convention, and uses the glossary nouns. |

Enforced by `scripts/structure_check_script.ts` (directory and file names) and by ESLint and `tsc` for the rest.

### 2. Unit root and top-level buckets

There is a single unit, `src/`, with `bootstrap/`, `core/`, `shared/` and `domains/`.
There is no `contracts/` or `generated/` yet, because nothing is generated. Buckets are created only when needed.

- **core/** holds domain-agnostic infrastructure, grouped by concern: `database`, `filesystem`, `logging`, `pacing`, `process`, `text`, `time`.
- **shared/** holds contracts that several domains use: the `ZaloClient` interface and `ThreadType` (used by every sync, messaging and directory feature), the CLI context, and data paths. Each one passes the Rule of Three.
- **bootstrap/** is the composition root: `cli_module.ts` now, and `mcp_module.ts` from step 3.

### 3. Six domains

| Domain | Why it is a separate domain |
|---|---|
| `identity` | Session secrets and the account it logs into. Its own change rate (login flow) and its own risk (credentials). |
| `directory` | Who the account knows: contacts, groups, group and friend events. Stable reference data that every other domain points at. |
| `messaging` | What was said: conversations, messages and their children, search, export, and from step 3 the outbound side. This is the core of the product. |
| `media` | Files carried by messages. It grows separately in step 3 (downloads, dedupe, disk limits) and has different failure modes (network, disk). |
| `sync` | Getting data in: account sync, the listener, ingest, checkpoints, runs, and from step 3 listener leases. All of it is pacing, retries and process concerns. |
| `reporting` | Read-only views across everything (stats). Kept separate so read paths never pick up write logic. |
| `integration` | The owner's agent apps: finding them and keeping Zano-relay's entry in their MCP config. Added 2026-12-15 with the writes of [ADR-0007](ADR-0007-local-config-ui-and-send-policy.md) §9 (it was `bootstrap/agent_app_module.ts` while read-only). |
| `notification` | Added by [ADR-0004](ADR-0004-webhook-notifications.md): telling the owner's systems (webhook) about new messages and session loss. Its own failure modes (a receiver that is down or refuses) and retry policy. |

Six (seven since ADR-0004, eight since 2026-12-15) is within the constitution's 4–8 range. Each domain has one reason to change. A new domain needs a new ADR; the structure check
rejects any domain name not in this list.

### 4. Ratified role suffixes

| Folder | Suffix | Primary symbol | Notes |
|---|---|---|---|
| `models/` | `_model` | the noun without "Model" (`contact_model.ts` → `Contact`) | Types, value objects, domain errors, and tiny pure factories such as `emptyIngestCounters`. |
| `services/` | `_service`, `_engine` | `<Noun>Service` / `<Noun>Engine` | Pure logic. |
| `usecases/` | `_usecase` | `<Verb><Noun>UseCase` | One workflow each. "UseCase" is PascalCased as two words, following the constitution. |
| `adapters/` | `_repository`, `_adapter`, `_mapper` | `<Noun>Repository` / `Adapter` / `Mapper` | Repositories own SQL for their tables. Mappers turn zca-js payloads into models. Adapters wrap other I/O (zca-js, files). |
| `interface/` | `_handler` | `<Noun>Handler` | CLI command registration, and MCP tool registration from step 3. |
| `bootstrap/` | `_module` | `<Name>Module` | Composition roots. |
| `core/` | `_service`, `_engine`, `_adapter` | as above | `_service` means pure with no I/O (`TimeService`); `_adapter` means it does I/O (`DatabaseAdapter`). |
| `shared/` | `_model`, `_config`, `_adapter`, `_service` | as above | **Extra role `_config`**: resolving settings from flags, env and files (`DataPathConfig`, and `AppConfig` in step 3). It is not a model (it reads the environment) and not an adapter (it is not an external system). |
| `tests/` | `_test` (executable), `_fixture`, `_fake` | — | **Extra roles**: `_fixture` holds data and setup builders, `_fake` holds test doubles (`FakeZaloClient`). Keeping them out of `_test` follows the constitution's test-isolation rule. |
| `scripts/` | `_script` | — | **Extra role** for repo tooling (see KV-03). |

**Alignment.** Every file's primary export matches its filename 1-to-1. Modules made of functions export one frozen namespace
object named after the file, e.g. `export const TimeService = { parseTime, toInt, iso } as const;`. Callers then write
`TimeService.parseTime(...)`, and a search for the file name finds every call site. Classes are named after their file.
Secondary exports such as types, errors and constants are allowed beside the primary one. The structure check verifies all of this.

### 5. Import direction

```
bootstrap ──▶ domains/*/*/index.ts ──▶ shared ──▶ core
inside a feature: interface ──▶ usecases ──▶ adapters ──▶ models
                                       └──▶ services ──▶ models
```

Enforced by `dependency-cruiser` **18.9.0** (pinned in devDependencies), configured in `.dependency-cruiser.cjs`, and run by `make check`.

- **Layer matrix:**
  - `core` imports nothing from the app.
  - `shared` never imports `domains` or `bootstrap`.
  - `domains` never import `bootstrap`.
  - `bootstrap` imports features only through their `index.ts`.
- **Entrypoint only:** another feature is reached only through its `index.ts`. The rule uses `$1/$2` path groups, so a feature's own files import each other directly.
- **Types-only below usecases:** `models`, `services` and `adapters` may import another feature's *types*, but only `usecases`, `interface` and `index.ts` may call into another feature at runtime. Cross-feature orchestration therefore lives in one place.
- **Intra-feature layering:**
  - `models` are leaves.
  - `services` never import adapters, usecases or interface.
  - `adapters` never import usecases or services (constitution §3.1: models, `shared`, `core` only); a usecase runs the service and passes its result to the adapter.
  - `usecases` never import interface.
  - `interface` never imports adapters or services: it calls usecases and reads models (a usecase exposes any rule an interface needs, e.g. `CollectStatsUseCase.text`, `DownloadAttachmentUseCase.downloadable`).
  - No file imports its own feature's `index.ts`, which avoids cycles.
- **Pure layers:** `models` and `services` never import a `core` or `shared` `_adapter`, nor Node I/O modules (`fs`, `net`, `http`, `child_process`, `sqlite`, …). **Local refinement:** they *may* import pure `core` services (`TimeService`, `ValueTextService`). The constitution lists only `models` and `shared` for these layers, but those core services are I/O-free primitives with no domain knowledge, and copying them into `shared/` to satisfy the letter of the rule would duplicate code.
- **Hygiene:**
  - `no-circular`, `not-to-unresolvable`.
  - `not-to-dev-dependency`: src never imports a devDependency at runtime.
  - `zca-js-only-in-client-adapter`: the unofficial library is loaded at runtime in exactly one file.

Both gates were shown to fail on deliberate violations (see the step 2 commit message and the worker report).

### 6. Feature entrypoints and table ownership

- Every feature has exactly one `index.ts`, which only re-exports, plus `*_OWNED_TABLES` constants. The structure check rejects functions and classes in it.
- **One owning feature per table.** The full map is in the [domain map](../domain-map.md). Only the owner's repository writes its tables. Other features call the owner's repository or usecase through its `index.ts`. Two examples from the split:
  - The self contact written at login now goes through `ContactRepository`, called from `SaveAccountUseCase`, instead of the account repository writing to `users`.
  - Attachments are now written by the ingest usecase through `AttachmentRepository`, using the `applied` flag returned by `upsertMessage`.
- **Cross-owner read joins** are allowed only in read-only display queries, and each one is listed in KV-05. Writes across owners are never allowed.
- `schema_migrations` belongs to `core/database` (infrastructure, no domain).

### 7. Where CLI and MCP sit

- **CLI:**
  - `bootstrap/cli_module.ts` builds the commander program, then calls `<Feature>Handler.register(program, deps)` for each feature that has commands: session, account_sync, listener, stats, export, messages.
  - Each handler lives in its feature's `interface/`.
  - `db:*` commands stay in bootstrap (KV-07).
  - `src/cli.ts` is only the bin shim (KV-01).
- **MCP (step 3), handler per feature:**
  - Each feature that exposes tools gets `interface/<noun>_tool_handler.ts` exporting `<Noun>ToolHandler.register(server, context)`.
  - `bootstrap/mcp_module.ts` creates the `McpServer`, chooses the transport (stdio by default, Streamable HTTP on 127.0.0.1 with a bearer token), and calls each feature's `register`. Write tools are registered only when the config enables sending.
  - Deleting a feature therefore means deleting its folder and its one registration line.

### 8. Tests

- Tests live in `tests/unit/` and `tests/integration/` and mirror `src/`. `tests/unit/<path>/<stem>_test.ts` tests `src/<path>/<stem>.ts`, and the structure check fails when the source file does not exist.
- Shared helpers live in `tests/fixtures/` (`_fixture`) and `tests/support/` (`_fixture`, `_fake`), and must not import `node:test`.
- Tests may import feature internals (KV-09) and are excluded from depcruise.
- The test glob is `tests/**/*_test.ts`.

### 9. Vocabulary

- One canonical noun per concept, recorded in the [glossary](../glossary.md).
- Old table names that differ from the canonical noun (`users` for contact, `chat_groups` for group) stay, and are logged as KV-04: renaming them would break saved SQL and needs table rebuilds. New tables follow the rule.
- **undo** is canonical for withdrawing a sent message for everyone. It matches zca-js (`api.undo`, listener event `"undo"`) and the existing `message_events.event_type = 'undo'`. The glossary maps "recall" and the Vietnamese "thu hồi" to it, and the MCP tool `undo_message` must say in its description that it *recalls (thu hồi)* one of your own sent messages for everyone, so that agents searching for either word find it.
- zca-js payload types that clash with canonical nouns are imported with a `Zalo` prefix.

## Consequences

- Positive:
  - The MCP work landed in fixed coordinates (recorded in the domain map and ADR-0002) and two gates catch drift.
  - Table ownership is explicit and partly machine-checked through the `*_OWNED_TABLES` constants.
- Negative:
  - Call sites are longer (`TimeService.iso(...)`).
  - Repositories were split into more files.
  - Nine known violations stay, each with a written reason and exit plan.
- Cost of change: adding a domain or a role suffix needs a new ADR plus an edit to `scripts/structure_check_script.ts`.

## Alternatives considered

- **Keep the layer folders** (`services/`, `repositories/`) and only rename files. Rejected: ownership would stay implicit, and the MCP code would land in `services/`.
- **camelCase or kebab-case file names.** Rejected: the constitution's role-suffix examples are snake_case, and snake_case matches the SQL and MCP tool names, so one casing covers three surfaces.
- **ESLint `import/no-restricted-paths` or `eslint-plugin-boundaries`** instead of dependency-cruiser. Rejected: both need extra plugins with weaker path-group support. dependency-cruiser handles `$1/$2` same-feature matching, type-only distinctions and cycle detection, and fits in one config file.
- **Rename `users` and `chat_groups` now.** Rejected: it needs a table rebuild, breaks saved queries, and the restructure must keep behaviour unchanged.
