-- migrate: foreign_keys=off
-- 0003: send allowlist bindings and tool-named send actions.
--   1. allowlist_bindings  a send.allowlist name entry, bound once to one Zalo thread and then frozen
--                          for every process on this database (messaging/outbound)
--   2. send_attempts.action uses the tool names: 'react' → 'react_to_message', 'mark_read' → 'mark_conversation_read'
--
-- send_attempts is rebuilt because SQLite cannot change a CHECK constraint in place (same procedure
-- as 0002; nothing references send_attempts, and the runner runs PRAGMA foreign_key_check before COMMIT).

-- ---------- 1. allowlist_bindings ----------
-- A name can be changed by other people, so a name entry is resolved once, to the single conversation
-- that has it, and the Zalo thread id is kept here. Later renames, and new processes (each MCP stdio
-- agent session is one), reuse the row. `zano-relay allowlist --reset` deletes rows to bind again.
CREATE TABLE allowlist_bindings (
    -- the send.allowlist entry as written in config.yaml (trimmed), e.g. 'group:Gia đình'
    entry           TEXT    PRIMARY KEY,
    account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    thread_type     TEXT    NOT NULL CHECK (thread_type IN ('user', 'group')),
    zalo_thread_id  TEXT    NOT NULL,
    -- the conversation's name when it was bound (audit; it may have changed since)
    bound_name      TEXT    NOT NULL,
    bound_at        INTEGER NOT NULL
) STRICT;

-- ---------- 2. send_attempts: actions named like the tools ----------
CREATE TABLE send_attempts_new (
    id              INTEGER PRIMARY KEY,
    -- NULL when the attempt was refused before any account was known (e.g. not logged in)
    account_id      INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
    action          TEXT    NOT NULL CHECK (action IN ('send_message', 'send_image', 'send_file', 'react_to_message', 'undo_message', 'mark_conversation_read')),
    status          TEXT    NOT NULL CHECK (status IN ('pending', 'sent', 'dry_run', 'refused', 'failed')),
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    thread_type     TEXT    CHECK (thread_type IN ('user', 'group')),
    zalo_thread_id  TEXT,
    -- display name of the target when the attempt was made (names change; this is the audit trail)
    target_label    TEXT,
    -- message created by a send, or targeted by react / undo / mark-read
    message_id      INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    result_msg_id   TEXT,
    reason          TEXT,
    -- tool arguments after redaction; file contents are never stored, only name/size/sha256
    request_json    TEXT    NOT NULL,
    pid             INTEGER NOT NULL,
    created_at      INTEGER NOT NULL,
    finished_at     INTEGER
) STRICT;

INSERT INTO send_attempts_new (id, account_id, action, status, conversation_id, thread_type, zalo_thread_id, target_label,
                               message_id, result_msg_id, reason, request_json, pid, created_at, finished_at)
SELECT id, account_id,
       CASE action WHEN 'react' THEN 'react_to_message' WHEN 'mark_read' THEN 'mark_conversation_read' ELSE action END,
       status, conversation_id, thread_type, zalo_thread_id, target_label,
       message_id, result_msg_id, reason, request_json, pid, created_at, finished_at
FROM send_attempts;

DROP TABLE send_attempts;
ALTER TABLE send_attempts_new RENAME TO send_attempts;
CREATE INDEX ix_send_attempts_account_created ON send_attempts (account_id, created_at);
