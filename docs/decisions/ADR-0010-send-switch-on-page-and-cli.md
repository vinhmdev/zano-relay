# ADR-0010: The send switch lives in config.yaml, is flipped from the config page and the CLI, and is read on every write

- Status: accepted (2026-12-11)
- Deciders: Vinh (owner). Request of 2026-12-11, verbatim: "Trên UI và mcp cùng bổ sung chức năng config cho phép/ không
  cho phép gửi tin nhắn qua zalo. Hiện tại tôi xem trên UI, không thấy chổ nào để bật cho phép gửi cả". Narrowed the
  same day (item 379), verbatim: "bật tắt trên website và command, không lắp công tắt này vào mcp".
- Amends: [ADR-0007](ADR-0007-local-config-ui-and-send-policy.md) §4 (where the send switch lives and who changes it),
  §6 step 1 and §12.2 (the overview card). Per-conversation modes (§4 to §7) are unchanged and still not built.
- Related: [glossary](../glossary.md) (send switch), [domain map](../domain-map.md) (`messaging/outbound`), contract
  `contracts/config_ui_api.openapi.yaml` 0.6.0 (`GET, PUT /instances/{instance}/send-settings`).

## Context

Every Zalo write goes through `ExecuteOutboundActionUseCase`, gated first by `send.enabled` in config.yaml. Until now that
key was read once per process: the MCP server registered its write tools only when it was true at start, and the owner
changed it by editing the file and restarting every agent and the daemon. The config page showed it read-only. The owner
looked for a switch on the page and found none.

ADR-0007 §4 had designed two levels: `send.enabled` as a hand-edited "ceiling" in config.yaml, and a separate "MCP send
switch" in a database table (`send_settings.is_mcp_send_enabled`) that the page would flip. That design was never built.
With it, the owner's live config (`send.enabled: false`) would still need a hand edit before the page switch did anything,
which is the problem he reported.

The owner's product notes: per-person and per-group modes (Cho phép / Chỉ nháp / Chặn) are the later vision; this switch
is the master switch above them and is built now on its own.

## Decision

1. **One switch, `send.enabled` in the instance's config.yaml**, called the *send switch* ("Cho phép gửi tin qua Zalo").
   There is no second, database-held MCP switch: ADR-0007's `is_mcp_send_enabled` is dropped, and its "ceiling" and
   "MCP send switch" are this one key. Per-conversation modes, when built, sit under it.
2. **Read on every write, by every process.** `ExecuteOutboundActionUseCase` re-reads the file (same checks as at start:
   mode 0600, valid YAML, schema) at each call through `SendSettingsRepository`; nothing caches it. A file that cannot be
   read refuses the write (fail closed). The other `send` values (`dry_run`, `allowlist`, limits, `upload_dirs`) are still
   read at start.
3. **Write tools are always registered**, except under `mcp --read-only`, which still lists none. While the switch is off
   each write tool refuses before it looks anything up, audits the refusal in `send_attempts` (`account_id` NULL), and
   says in Vietnamese (with one English sentence) that only the owner turns sending on, naming the config page and the
   exact `config send on` command for the instance. So a change reaches running stdio servers and the daemon's HTTP MCP
   at their next call, with no restart. The switch is read again just before the Zalo call, after login and the shared
   pacer, so a write already waiting when the owner turns sending off is refused too.
4. **Only the owner flips it, from two places.**
   - The config page: a full-width card first on **Tổng quan**, a `role="switch"` toggle labelled "Cho phép gửi tin qua
     Zalo" with its state. Turning on asks once more on the card (never a browser dialog); turning off is immediate. The
     card says what still stops a real message (dry run on, an empty allowlist) and that the change applies at once.
     API: `GET, PUT /instances/{instance}/send-settings` (PUT body `{ "is_send_enabled": true|false }`), behind the
     server's existing Host, Origin, Sec-Fetch-Site and JSON checks (ADR-0007 §3).
   - The CLI: `npx github:vinhmdev/zano-relay config send [on|off]` (no argument shows the state).
   - **No MCP tool reads or changes it** (owner decision, item 379). An agent learns it is off only from a refusal.
     `get_sync_status` reports `dry_run`, the limits and the allowlist under `send`, but not `enabled`.
5. **Writing config.yaml keeps the owner's file**: `AppConfig.setConfigValue` edits the YAML document in place (comments,
   key order and every other value kept), validates the result against the schema, writes atomically (temp file and
   rename) with mode 0600, follows a symlink to its target, never rewrites a file that is broken or readable by others,
   and redoes the edit when another writer changed the file in between (up to three tries). The same value again leaves
   the file untouched. A missing config.yaml (a default instance never initialised) is created with only this key. Output
   has no line folding and no padding inside flow lists (`[a, b]`), and keeps CRLF line endings, so on the `init-config`
   file only the edited line changes; the `yaml` library still collapses several spaces before an end-of-line comment to
   one. A dangling symlink is refused rather than replaced by a plain file.

6. **What the switch does not stop.** It closes every MCP path; it is not a boundary against a process running as the
   owner's OS user, which could always edit config.yaml (or run `config send on`, or call the page API with forged
   headers, which only stop browsers). The refusal is therefore addressed to the agent: it names the page and the
   command for the owner and tells the agent not to run them, edit the file or call the API, and to ask the owner.
   [Limits and risks](../limits-and-risks.md#rủi-ro) says the same to the owner.

## Why config.yaml and not the database

ADR-0007 §4 put the switch in the database because config was read once per process (stale until restart), because
rewriting YAML loses comments, and because a page writing the token's file widens its reach. This decision answers each:
the switch is re-read on every write (point 2); the edit is a document edit that keeps comments (point 5); and the page
can change one boolean key only, through a strict body, behind the same checks as every other write. In exchange the
owner keeps one place for the setting, the one the CLI, the docs and his existing file already use.

## Consequences

- Positive: the owner turns sending on and off from the page or one command, effective at once for every agent; the
  default stays off; no MCP tool can turn it on (an agent with a shell as the owner's user still could, point 6).
- Agents now see the six write tools in every non-read-only server, even with sending off; each call is refused and
  audited. Agent processes started with a build from before this change still decide at their start; they pick up the
  live switch after one restart.
- Concurrent writers: a write that finds the file changed since it read it starts over on the new content; a hand edit
  saved in the same instant as the page's write can still overwrite it, as with any two editors of one file.
- Tests: `tests/unit/shared/config/app_config_test.ts` (in-place edit, comments, symlink, broken and loose files, schema),
  `tests/integration/bootstrap/mcp_module_test.ts` (every write tool refuses while off, the switch reaches a running server,
  fail closed, named-instance commands, no switch tool), `tests/integration/bootstrap/ui_module_test.ts` (GET and PUT,
  422 bodies, 409 on a broken file, every request check leaves the file byte for byte unchanged),
  `tests/integration/bootstrap/cli_module_test.ts` (`config send`), and the page's
  `send_switch_screen_test.tsx` and `instance_status_screen_test.tsx`.
