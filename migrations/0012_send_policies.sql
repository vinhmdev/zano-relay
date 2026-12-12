-- 0012: per-conversation send modes (messaging/send_policies, ADR-0007 §4, §6, §14, "Send modes, as built").
-- Each conversation has a send mode: auto_send (Cho phép: agents may send), draft_only (Chỉ nháp: agents only draft) or
-- blocked (Chặn: no ping, no write, no draft; agents can still read it). Groups also have a group trigger: mention_only
-- (pinged and allowed to act only on messages that tag the owner; @All does not count) or needs_answer (pinged on every
-- message; without a tag an agent may only draft). A conversation without its own value follows the account's default
-- for its type. is_hidden_from_mcp ("Ẩn khỏi agent") hides it from every MCP read tool, search, list and ping.
--
-- Policies are keyed by (account_id, thread_type, zalo_thread_id), never by conversation_id or a name (ADR-0002 §5).
-- The one-time import of config send.allowlist (in code: SQL cannot read YAML) writes auto_send rows and the import hash.

CREATE TABLE send_policy_defaults (
    account_id            INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    default_user_mode     TEXT    NOT NULL CHECK (default_user_mode IN ('auto_send', 'draft_only', 'blocked')),
    default_group_mode    TEXT    NOT NULL CHECK (default_group_mode IN ('auto_send', 'draft_only', 'blocked')),
    default_group_trigger TEXT    NOT NULL CHECK (default_group_trigger IN ('mention_only', 'needs_answer')),
    -- sha256 of the send.allowlist entries imported once (NULL: the config had none); a later change is ignored with a warning
    allowlist_import_hash TEXT,
    allowlist_imported_at INTEGER NOT NULL,
    -- +1 on every change; writes send the version they read and lose on a mismatch
    version               INTEGER NOT NULL DEFAULT 1,
    updated_at            INTEGER NOT NULL,
    updated_by            TEXT    NOT NULL CHECK (updated_by IN ('import', 'owner_ui', 'cli'))
);

CREATE TABLE conversation_policies (
    id                 INTEGER PRIMARY KEY,
    account_id         INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    thread_type        TEXT    NOT NULL CHECK (thread_type IN ('user', 'group')),
    zalo_thread_id     TEXT    NOT NULL,
    -- NULL: the account's default for this thread type applies (a row may exist only to hide the conversation)
    mode               TEXT    CHECK (mode IN ('auto_send', 'draft_only', 'blocked')),
    -- groups only; NULL: the account's default group trigger applies
    group_trigger      TEXT    CHECK (group_trigger IN ('mention_only', 'needs_answer')),
    is_hidden_from_mcp INTEGER NOT NULL DEFAULT 0 CHECK (is_hidden_from_mcp IN (0, 1)),
    version            INTEGER NOT NULL DEFAULT 1,
    updated_at         INTEGER NOT NULL,
    updated_by         TEXT    NOT NULL CHECK (updated_by IN ('import', 'owner_ui', 'cli')),
    UNIQUE (account_id, thread_type, zalo_thread_id),
    CHECK (thread_type = 'group' OR group_trigger IS NULL)
);

-- append-only: every permission change, who made it, the values before and after
CREATE TABLE send_policy_changes (
    id             INTEGER PRIMARY KEY,
    account_id     INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    subject        TEXT    NOT NULL CHECK (subject IN ('send_policy_defaults', 'conversation_policy')),
    thread_type    TEXT    CHECK (thread_type IN ('user', 'group')),
    zalo_thread_id TEXT,
    -- the conversation's name at the time of the change
    target_label   TEXT,
    before_json    TEXT,
    after_json     TEXT,
    changed_by     TEXT    NOT NULL CHECK (changed_by IN ('import', 'owner_ui', 'cli')),
    changed_at     INTEGER NOT NULL
);

CREATE INDEX ix_send_policy_changes_account ON send_policy_changes (account_id, id);
