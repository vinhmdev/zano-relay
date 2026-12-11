-- migrate: foreign_keys=off
-- 0002: MCP server.
--   1. messages.source / content_source accept 'sent' (a message this tool sent; the listener echo merges into it)
--   2. send_attempts    audit row for every send / react / undo / mark-read attempt (messaging/outbound)
--   3. listener_leases  which process owns the account's single web listener (sync/listener_leases)
--   4. media_files      attachments downloaded to the media dir (media/media_files)
--   5. pacing_slots     shared 1.5 s pacing of Zalo API calls across processes (core/pacing)
--
-- SQLite cannot change a CHECK constraint in place, so `messages` is rebuilt with the documented
-- 12-step procedure (https://sqlite.org/lang_altertable.html#otheralter). The first line above makes
-- the migration runner switch foreign_keys OFF around this transaction (it cannot be switched inside
-- one): with it ON, DROP TABLE messages would cascade-delete every attachment, reaction and mention.
-- The runner runs PRAGMA foreign_key_check before COMMIT and refuses to commit on any violation.

-- ---------- 1. messages: add 'sent' ----------
CREATE TABLE messages_new (
    id                  INTEGER PRIMARY KEY,
    account_id          INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    conversation_id     INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    sender_user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
    sender_zalo_uid     TEXT,
    -- Zalo global message id; for phone-sync rows without one: 'cli:<sender>:<cliMsgId>'
    msg_id              TEXT    NOT NULL,
    cli_msg_id          TEXT,
    msg_type            TEXT    NOT NULL,
    kind                TEXT    NOT NULL CHECK (kind IN (
                            'text', 'photo', 'sticker', 'file', 'video', 'voice', 'gif',
                            'link', 'location', 'contact', 'poll', 'todo', 'other')),
    content_text        TEXT,
    content_json        TEXT,
    quote_msg_id        TEXT,
    quote_cli_msg_id    TEXT,
    quote_sender_uid    TEXT,
    quote_text          TEXT,
    reply_to_message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    sent_at             INTEGER NOT NULL,
    is_self             INTEGER NOT NULL CHECK (is_self IN (0, 1)),
    ttl                 INTEGER,
    is_deleted          INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1)),
    deleted_at          INTEGER,
    -- first source that stored the row (never changes); 'sent' = written by this tool right after sending
    source              TEXT    NOT NULL CHECK (source IN ('listen', 'old_messages', 'cloud_history', 'phone_sync', 'sent')),
    -- source whose payload currently backs msg_type/kind/sent_at/content/raw_json; a re-delivery from a
    -- lower-ranked source (listen = cloud_history > old_messages > phone_sync > sent) never replaces it
    content_source      TEXT    NOT NULL CHECK (content_source IN ('listen', 'old_messages', 'cloud_history', 'phone_sync', 'sent')),
    raw_json            TEXT    NOT NULL,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL,
    UNIQUE (account_id, msg_id)
) STRICT;

INSERT INTO messages_new (id, account_id, conversation_id, sender_user_id, sender_zalo_uid, msg_id, cli_msg_id, msg_type, kind,
                          content_text, content_json, quote_msg_id, quote_cli_msg_id, quote_sender_uid, quote_text,
                          reply_to_message_id, sent_at, is_self, ttl, is_deleted, deleted_at, source, content_source,
                          raw_json, created_at, updated_at)
SELECT id, account_id, conversation_id, sender_user_id, sender_zalo_uid, msg_id, cli_msg_id, msg_type, kind,
       content_text, content_json, quote_msg_id, quote_cli_msg_id, quote_sender_uid, quote_text,
       reply_to_message_id, sent_at, is_self, ttl, is_deleted, deleted_at, source, content_source,
       raw_json, created_at, updated_at
FROM messages;

-- drops the old table's indexes and FTS triggers too; messages_fts (rowid = messages.id) keeps its rows
DROP TABLE messages;
ALTER TABLE messages_new RENAME TO messages;

CREATE INDEX ix_messages_conversation_sent ON messages (conversation_id, sent_at);
CREATE INDEX ix_messages_sender_sent       ON messages (sender_user_id, sent_at);
CREATE INDEX ix_messages_account_sent      ON messages (account_id, sent_at);
CREATE INDEX ix_messages_cli               ON messages (account_id, cli_msg_id);
CREATE INDEX ix_messages_reply_to          ON messages (reply_to_message_id) WHERE reply_to_message_id IS NOT NULL;
CREATE INDEX ix_messages_quote             ON messages (account_id, quote_msg_id) WHERE quote_msg_id IS NOT NULL;

CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages
WHEN NEW.content_text IS NOT NULL
BEGIN
    INSERT INTO messages_fts (rowid, body)
    VALUES (NEW.id, replace(replace(NEW.content_text, 'đ', 'd'), 'Đ', 'D'));
END;

CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages
BEGIN
    DELETE FROM messages_fts WHERE rowid = OLD.id;
END;

CREATE TRIGGER messages_fts_au AFTER UPDATE OF content_text ON messages
WHEN OLD.content_text IS NOT NEW.content_text
BEGIN
    DELETE FROM messages_fts WHERE rowid = OLD.id;
    INSERT INTO messages_fts (rowid, body)
    SELECT NEW.id, replace(replace(NEW.content_text, 'đ', 'd'), 'Đ', 'D')
    WHERE NEW.content_text IS NOT NULL;
END;

-- ---------- 2. send_attempts ----------
-- One row per write-tool call, whatever happened: 'pending' while the Zalo call is in flight, then
-- 'sent', 'dry_run', 'refused' (allowlist, rate limit, not own message, ...) or 'failed'.
-- Rate limits count 'pending' + 'sent' + 'failed' rows, across every process sharing this database.
CREATE TABLE send_attempts (
    id              INTEGER PRIMARY KEY,
    -- NULL when the attempt was refused before any account was known (e.g. not logged in)
    account_id      INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
    action          TEXT    NOT NULL CHECK (action IN ('send_message', 'send_image', 'send_file', 'react', 'undo_message', 'mark_read')),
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

CREATE INDEX ix_send_attempts_account_created ON send_attempts (account_id, created_at);

-- ---------- 3. listener_leases ----------
-- Zalo allows one web listener per account. The process holding this row owns it; others stay
-- read-only. A lease whose process is gone (same host) or whose heartbeat is stale can be taken over.
CREATE TABLE listener_leases (
    account_id      INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    holder_id       TEXT    NOT NULL,
    holder_kind     TEXT    NOT NULL CHECK (holder_kind IN ('listen', 'daemon', 'phone_sync')),
    pid             INTEGER NOT NULL,
    hostname        TEXT    NOT NULL,
    acquired_at     INTEGER NOT NULL,
    heartbeat_at    INTEGER NOT NULL
) STRICT;

-- ---------- 4. media_files ----------
-- One row per downloaded attachment; identical bytes are stored once on disk (rel_path is derived
-- from sha256 only, never from a URL or a sender-chosen file name).
CREATE TABLE media_files (
    id                  INTEGER PRIMARY KEY,
    account_id          INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    message_id          INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    -- attachments.ordinal: stable across re-ingest, unlike attachments.id
    attachment_ordinal  INTEGER NOT NULL,
    -- sha256 of the URL that was fetched (the URL itself may carry access tokens)
    source_url_sha256   TEXT    NOT NULL,
    sha256              TEXT    NOT NULL,
    -- relative to the media dir, e.g. 'ab/ab12…ef.jpg'
    rel_path            TEXT    NOT NULL,
    mime_type           TEXT    NOT NULL,
    size_bytes          INTEGER NOT NULL,
    downloaded_at       INTEGER NOT NULL,
    UNIQUE (message_id, attachment_ordinal)
) STRICT;

CREATE INDEX ix_media_files_sha256 ON media_files (sha256);

-- ---------- 5. pacing_slots ----------
-- Next free time slot for a Zalo API call, per account. Every process sharing this database (stdio
-- MCP instances, the daemon, `sync`) reserves its slot here inside BEGIN IMMEDIATE, so calls stay
-- ≥ pacing.min_delay_ms apart across processes, not just within one.
CREATE TABLE pacing_slots (
    scope           TEXT    PRIMARY KEY,
    next_slot_at    INTEGER NOT NULL
) STRICT;
