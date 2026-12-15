# Domain map

Where every capability lives, and which feature owns every table. Paths are relative to `src/domains/`.
The rules behind this layout are in [ADR-0001](decisions/ADR-0001-adopt-structure-constitution.md). Nouns are in [glossary](glossary.md).

```
src/
├── bootstrap/          composition roots: cli_module.ts (commander program, db:*, mcp, daemon, init-config, exit codes),
│                       mcp_module.ts (tool context, every tool handler, stdio and HTTP transports, HTTP port check),
│                       daemon_module.ts (the listener lease holder: listener, periodic sync, auto-download, webhook, HTTP MCP),
│                       instance_module.ts (instances, instance create, instance status: ADR-0005),
│                       daemon_launchd_module.ts (background listener: install after a QR login, Bật lại, logout, uninstall: ADR-0008)
├── core/               domain-agnostic infrastructure: database, filesystem, logging, media (image probe), network (https download,
│                       port probe), pacing (in-process and SQLite-shared), process (liveness, launchd job state), text, time
├── shared/             contracts used by several domains: cli context, config.yaml + data paths + instances (names, layout,
│                       data-dir marker, clash checks), MCP tool context and result shapes, id-or-name resolution result,
│                       ZaloClient interface, ThreadType
├── domains/<domain>/<feature>/
│     index.ts          the feature's only public surface
│     models/ services/ usecases/ adapters/ interface/   (created only when needed)
└── cli.ts              bin shim → bootstrap (see known-violations)
```

## Domains and features

| Domain | Feature | What it does | Owned tables | Interface (CLI / MCP tools) |
|---|---|---|---|---|
| **identity**: who is logged in | `session` | QR login, session.json read/write, connecting a `ZaloClient` (the only runtime import of zca-js), the streak of logins that could not reach Zalo, the session state without logging in (`CheckSessionUseCase`, for `instances`) | `login_unavailable_streak` (and the file `session.json`) | `login` |
| | `account` | The logged-in account and its self contact | `accounts` | — |
| **directory**: who and which groups the account knows | `contacts` | Friends, group members, message senders; id-or-name lookup | `users` | MCP `list_contacts`, `get_contact` |
| | `groups` | Groups and their membership | `chat_groups`, `group_members` | MCP `list_groups`, `get_group_members` |
| | `zalo_events` | Group and friend events, kept as received | `zalo_events` | — |
| **messaging**: what was said | `conversations` | 1-1 and group conversations, and their latest activity | `conversations` | MCP `list_conversations` |
| | `messages` | Messages and their children; full-text search; per-source coverage | `messages`, `message_mentions`, `reactions`, `message_events`; reads `messages_fts`, which SQLite triggers in the migrations keep in sync (no code writes it) | `search`; MCP `get_messages`, `get_message`, `search_messages`, `list_messages_in_range`, `list_active_conversations` |
| | `export` | Rendering one conversation as md, json or csv | — | `export` |
| | `outbound` | Every write to Zalo (send, react, recall, mark read) behind the send switch, the conversation's send mode (`send_policies`), rate limits, dry run, pacing and the audit; an owner-approved write (`origin` `owner_ui`, `owner_zalo`) skips the send switch and the agent rules of the mode, never **Chặn**, the limits or the dry run; `origin` `system` writes only to the linked "Cloud của tôi", outside the live limits, and no other origin may write there; no origin writes to the account's own uid. Runs the one-time import of `send.allowlist` | `send_attempts`, `allowlist_bindings`, `cloud_threads`; the `send.enabled` key of config.yaml (the send switch, [ADR-0010](decisions/ADR-0010-send-switch-on-page-and-cli.md)) | `allowlist`, `config send [on\|off]`; config UI `GET, PUT /instances/{i}/send-settings`, `GET …/send-attempts`; MCP `send_message`, `send_image`, `send_file`, `react_to_message`, `undo_message`, `mark_conversation_read` (every server but `--read-only`; refused while `send.enabled` is false) |
| | `drafts` | An agent's `send_message` held back by the send mode, which only the owner sends or discards ([ADR-0007](decisions/ADR-0007-local-config-ui-and-send-policy.md) §7.1, §7.5): 24 h expiry, 3 waiting per conversation, 60 created per hour, optimistic `version`, a claim so a double click sends once; the owner's send goes through `outbound` with `origin` `owner_ui`. Cloud review (§7.2 to §7.4): the daemon posts a notice for each draft to "Cloud của tôi" (`origin` `system`), links that thread from a line the owner types there, reads his replies ("ok" sends with `origin` `owner_zalo`, "huỷ" discards), and closes drafts the owner answered himself | `drafts`, `cloud_review_state`; the `cloud_review.enabled` key of config.yaml | MCP `list_drafts` (read only; drafts come from `send_message`, no tool creates, edits, discards, sends or approves one); config page `GET /instances/{i}/drafts`, `…/drafts/{id}`, `POST …/send`, `…/discard`, `GET, PUT …/cloud-review`, `POST …/cloud-review/link/confirm`, `DELETE …/cloud-review/link`; `daemon` (Cloud review loop) |
| | `send_policies` | Per-conversation send modes (Cho phép, Chỉ nháp, Chặn), the group trigger, **Ẩn khỏi agent**, the account defaults and the change history ([ADR-0007](decisions/ADR-0007-local-config-ui-and-send-policy.md) §4, §6); the rules every agent write, draft and ping follow | `conversation_policies`, `send_policy_defaults`, `send_policy_changes` | `policy list`, `policy set`, `policy hide`, `policy unhide`, `policy defaults`, `policy history`; config page `GET /instances/{i}/conversations`, `PUT …/conversations/{id}/policy`, `GET …/policy-changes`, defaults through `PUT …/send-settings`; read by `outbound`, `drafts`, `webhook` and every MCP read tool (hidden conversations) |
| **media**: files carried by messages | `attachments` | Attachment URLs and metadata per message | `attachments` | — |
| | `media_files` | Downloaded bytes: https only, size cap while streaming, sha256-named and deduplicated in the media dir | `media_files` | MCP `list_attachments`, `get_attachment`, `download_media` |
| **sync**: getting data in | `sync_state` | Resume checkpoints | `sync_state` | — |
| | `sync_runs` | Run records; one sync at a time per account; guards against listener and phone sync overlapping | `sync_runs` | — |
| | `listener_leases` | Who owns the account's single web listener (pid, host, heartbeat) | `listener_leases` | — |
| | `phone_sync_requests` | Phone syncs asked for by the config UI: queued for the daemon when it holds the listener, or run by the UI itself after taking the free lease; picked up within 60 s or closed ([ADR-0007](decisions/ADR-0007-local-config-ui-and-send-policy.md) §5); any range, all history included, with progress on the row ([ADR-0009](decisions/ADR-0009-phone-sync-range.md)) | `phone_sync_requests` | config UI `POST /instances/{i}/phone-sync-requests` |
| | `ingest` | Writing one mapped payload across the owning repositories | — | — |
| | `account_sync` | Cloud pull (contacts, groups, members, group history), phone sync (any range, progress, paced id lookups: [ADR-0009](decisions/ADR-0009-phone-sync-range.md)), `sync_now`, the daemon's periodic sync | — | `sync`; MCP `get_sync_status`, `get_archive_coverage`, `sync_now`, `catch_up_messages`, `sync_from_phone` |
| | `listener` | Realtime websocket, catch-up on every (re)connect, reconnects; run by `listen` or the daemon. `CheckListenerFreeUseCase` checks the lease before any login, so a busy listener exits 4 (or makes `daemon --launchd` wait) | — | `listen` |
| **notification**: telling the owner's systems | `webhook` | Debounced per-conversation notifications of new messages and one notification per session loss, through a durable outbox, one row per ping target, delivered only by the listener owner; every POST names its instance and account; the ping targets and "Gửi thử" ([ADR-0007](decisions/ADR-0007-local-config-ui-and-send-policy.md) §10) ([ADR-0004](decisions/ADR-0004-webhook-notifications.md), [ADR-0005](decisions/ADR-0005-named-instances-one-account-each.md)) | `notification_batches`, `webhook_deliveries`, `session_incidents`; the file `webhook_targets.json` | `webhook status`, `ping-targets list\|add\|edit\|on\|off\|delete\|test`; config page `/instances/{i}/ping-targets`; part of MCP `get_sync_status` |
| **integration**: the owner's agent apps | `agent_apps` | Which agent apps are on this machine and whether each has a Zano-relay entry per instance; the entry as text to paste; adding, updating, removing and restoring it with a masked diff, a check that nothing changed, backups of the app's file and a log ([ADR-0007](decisions/ADR-0007-local-config-ui-and-send-policy.md) §9). Machine-level: reads every instance's config and fixed files under `$HOME`, opens no database | the file `agent_connections.log` | `agent-app snippet`; config page `GET /agent-apps`, `…/{app}/snippet`, `…/{app}/backups`, `POST …/{app}/plans`, `…/plans/{id}/apply` |
| **reporting**: looking back | `stats` | Row counts, top conversations, recent runs | — | `stats`; MCP `get_stats` |

Infrastructure tables do not belong to a domain:

| Table | Owner | Why |
|---|---|---|
| `schema_migrations` | `core/database/migration_adapter.ts` | Migration bookkeeping, used by every domain alike. |
| `pacing_slots` | `core/pacing/shared_pacing_adapter.ts` | The next free time slot for Zalo calls per account, shared by every process on the database; no domain meaning. |

The MCP server, the daemon and the config file are wired in `bootstrap/` and `shared/` (see
[ADR-0002](decisions/ADR-0002-single-listener-daemon.md)); each feature contributes its tools from
`interface/<noun>_tool_handler.ts`. The config UI (the `web` command, [ADR-0007](decisions/ADR-0007-local-config-ui-and-send-policy.md))
is wired the same way: `bootstrap/ui_module.ts` owns the HTTP server and its request checks (Host, Origin), each feature contributes its routes from
`interface/<noun>_http_handler.ts` (`session`: login, logout and daemon restart; `account_sync`: sync runs;
`phone_sync_requests`; `webhook`: ping targets; `outbound`: the send switch), and the route types live in `shared/ui/`. The machine-level
routes of `integration/agent_apps` ("Kết nối") are handed over by `bootstrap/ui_module.ts` without opening an instance. The background listener (its LaunchAgent, the
`GET/POST /instances/{i}/daemon…` routes and the hooks the login and logout call) is `bootstrap/daemon_launchd_module.ts`
(KV-07, [ADR-0008](decisions/ADR-0008-background-listener-autostart.md)); the UI shows it with `sync/listener`. The page itself is a second unit,
`apps/config_ui/`, which imports nothing from `src/`. It uses the server's domains where a screen belongs to one
(`identity/session` login and logout, `sync/account_sync`, `sync/listener` the background listener card,
`notification/ping_targets`, `messaging/send_settings` the send switch card on Tổng quan, `integration/agent_apps`) and adds one **UI-only domain** with no server feature of the same name:

| UI domain | Feature | What it shows | Server side |
|---|---|---|---|
| **instance** | `instances` | instance switcher, Tổng quan (overview) | `bootstrap/ui_module.ts` (`GET /instances`, `GET /instances/{i}/status`, `POST /instances/{i}/upgrade` through `bootstrap/instance_upgrade_module.ts`), composed from several features; instances are not a server domain (ADR-0005) |

**Instances** ([ADR-0005](decisions/ADR-0005-named-instances-one-account-each.md)) are not a domain: an instance is a
whole separate copy of everything above (its own database, so every table in this map exists once per instance). Every
instance uses the product's name, Zano-relay ([ADR-0006](decisions/ADR-0006-rename-to-zano-relay.md)): the default at
the root of `~/.config/zano-relay/` and `~/.local/share/zano-relay/` (label `local.zano-relay.daemon`), named ones under
`…/zano-relay/instances/<name>` (label `local.zano-relay.<name>`). The
instance name, its paths, the data-dir marker `instance.json` and the cross-instance checks live in `shared/config/`
(`instance_config.ts`, `instance_registry_adapter.ts`); the `instances` / `instance` commands in
`bootstrap/instance_module.ts`. The product names and the `ZANO_RELAY_*` environment rule (`product_name_config.ts`)
live in `shared/config/` too. No feature knows which instance it runs in, except `notification/webhook`, which is told
the name by bootstrap to put it in the payload.

## Who reads whose tables

Writes always go through the owner (its repository, or a usecase exported from its `index.ts`).
Some read-only queries join other features' tables in SQL. Each one is listed in
[known-violations](known-violations.md) (KV-05) with its exit plan.

```mermaid
flowchart LR
  subgraph identity
    session --> account
  end
  subgraph directory
    contacts; groups; zalo_events
  end
  subgraph messaging
    conversations; messages; export; outbound; drafts
  end
  subgraph media
    attachments; media_files
  end
  subgraph sync
    ingest; account_sync; listener; listener_leases; sync_state; sync_runs; phone_sync_requests
  end
  subgraph notification
    webhook
  end
  subgraph reporting
    stats
  end
  account --> contacts
  ingest --> conversations & messages & attachments & contacts & groups & zalo_events
  account_sync --> ingest & account & contacts & groups & conversations & messages & outbound & sync_state & sync_runs & listener_leases & session
  listener --> ingest & account & messages & zalo_events & sync_state & sync_runs & listener_leases & session
  messages --> conversations
  messages -. types .-> attachments
  export --> messages & conversations
  outbound --> ingest & account & groups & conversations & messages
  drafts --> account & conversations & messages & outbound
  media_files --> attachments & conversations & messages
  phone_sync_requests --> account & account_sync & listener_leases
  stats --> account & contacts & groups & conversations & messages & attachments & media_files & outbound & drafts & zalo_events & sync_state & sync_runs & listener_leases & webhook & phone_sync_requests
  webhook --> account & conversations
  webhook -. types .-> ingest & session
```

A solid arrow means "imports the `index.ts` of" at runtime; a dotted arrow means type-only imports.
Nothing but `stats` imports `webhook` (depcruise rule `notification-is-a-consumer`). Ingest and the listener expose
hooks (`IngestHooks.onNewMessages`, `ListenerHooks`); bootstrap plugs the webhook into the daemon's listener
(`daemon_module.ts`), into `listen` as a `ListenerCompanionFactory` (`cli_module.ts`), and into `get_sync_status`
through `McpToolContext.statusSections` (`mcp_module.ts`).
Known exception to "no domain cycles": `messaging/outbound` → `sync/ingest` while `sync` → `messaging` (KV-11). This is checked by `npm run boundaries`, which is part of `make check`.
