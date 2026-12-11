-- 0001_init: core schema for zano-relay.
-- Conventions:
--   * Every timestamp is UTC epoch milliseconds (INTEGER).
--   * Zalo identifiers are TEXT (they exceed 2^53 and must never be rounded).
--   * Every Zalo-derived table is scoped by account_id, so one database can hold
--     several logged-in accounts without id collisions.
--   * raw_json keeps the original zca-js payload so nothing is lost by mapping.

CREATE TABLE accounts (
    id              INTEGER PRIMARY KEY,
    zalo_uid        TEXT    NOT NULL UNIQUE,
    display_name    TEXT,
    zalo_name       TEXT,
    username        TEXT,
    phone_number    TEXT,
    avatar_url      TEXT,
    raw_json        TEXT,
    last_login_at   INTEGER,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
) STRICT;

-- Every Zalo user this account knows about: friends, group members, strangers who messaged.
CREATE TABLE users (
    id              INTEGER PRIMARY KEY,
    account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    zalo_uid        TEXT    NOT NULL,
    display_name    TEXT,
    zalo_name       TEXT,
    username        TEXT,
    phone_number    TEXT,
    avatar_url      TEXT,
    gender          INTEGER,
    dob             INTEGER,
    sdob            TEXT,
    status_text     TEXT,
    global_id       TEXT,
    is_friend       INTEGER NOT NULL DEFAULT 0 CHECK (is_friend IN (0, 1)),
    is_blocked      INTEGER NOT NULL DEFAULT 0 CHECK (is_blocked IN (0, 1)),
    source          TEXT    NOT NULL CHECK (source IN ('self', 'friend', 'group_member', 'message')),
    raw_json        TEXT,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    UNIQUE (account_id, zalo_uid)
) STRICT;

CREATE INDEX ix_users_account_friend ON users (account_id, is_friend);

CREATE TABLE chat_groups (
    id              INTEGER PRIMARY KEY,
    account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    zalo_group_id   TEXT    NOT NULL,
    name            TEXT,
    description     TEXT,
    group_type      INTEGER,
    creator_uid     TEXT,
    avatar_url      TEXT,
    total_member    INTEGER,
    version         TEXT,
    created_time    INTEGER,
    is_member       INTEGER NOT NULL DEFAULT 1 CHECK (is_member IN (0, 1)),
    raw_json        TEXT,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    UNIQUE (account_id, zalo_group_id)
) STRICT;

CREATE TABLE group_members (
    id              INTEGER PRIMARY KEY,
    group_id        INTEGER NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role            TEXT    NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
    is_active       INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    joined_at       INTEGER,
    left_at         INTEGER,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    UNIQUE (group_id, user_id)
) STRICT;

CREATE INDEX ix_group_members_user ON group_members (user_id);

-- One row per chat thread (1-1 or group) of an account.
CREATE TABLE conversations (
    id              INTEGER PRIMARY KEY,
    account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    thread_type     TEXT    NOT NULL CHECK (thread_type IN ('user', 'group')),
    zalo_thread_id  TEXT    NOT NULL,
    user_id         INTEGER REFERENCES users(id) ON DELETE SET NULL,
    group_id        INTEGER REFERENCES chat_groups(id) ON DELETE SET NULL,
    title           TEXT,
    last_message_at INTEGER,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    UNIQUE (account_id, zalo_thread_id, thread_type),
    CHECK (
        (thread_type = 'user'  AND group_id IS NULL) OR
        (thread_type = 'group' AND user_id  IS NULL)
    )
) STRICT;

CREATE INDEX ix_conversations_account_last ON conversations (account_id, last_message_at DESC);

CREATE TABLE messages (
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
    -- first source that stored the row (never changes)
    source              TEXT    NOT NULL CHECK (source IN ('listen', 'old_messages', 'cloud_history', 'phone_sync')),
    -- source whose payload currently backs msg_type/kind/sent_at/content/raw_json; a re-delivery
    -- from a lower-ranked source (listen = cloud_history > old_messages > phone_sync) never replaces it
    content_source      TEXT    NOT NULL CHECK (content_source IN ('listen', 'old_messages', 'cloud_history', 'phone_sync')),
    raw_json            TEXT    NOT NULL,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL,
    UNIQUE (account_id, msg_id)
) STRICT;

CREATE INDEX ix_messages_conversation_sent ON messages (conversation_id, sent_at);
CREATE INDEX ix_messages_sender_sent       ON messages (sender_user_id, sent_at);
CREATE INDEX ix_messages_account_sent      ON messages (account_id, sent_at);
CREATE INDEX ix_messages_cli               ON messages (account_id, cli_msg_id);
CREATE INDEX ix_messages_reply_to          ON messages (reply_to_message_id) WHERE reply_to_message_id IS NOT NULL;
CREATE INDEX ix_messages_quote             ON messages (account_id, quote_msg_id) WHERE quote_msg_id IS NOT NULL;

CREATE TABLE attachments (
    id              INTEGER PRIMARY KEY,
    message_id      INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    ordinal         INTEGER NOT NULL DEFAULT 0,
    kind            TEXT    NOT NULL,
    url             TEXT,
    thumb_url       TEXT,
    hd_url          TEXT,
    file_name       TEXT,
    file_ext        TEXT,
    file_size       INTEGER,
    width           INTEGER,
    height          INTEGER,
    duration_ms     INTEGER,
    checksum        TEXT,
    raw_json        TEXT,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    UNIQUE (message_id, ordinal)
) STRICT;

CREATE INDEX ix_attachments_kind ON attachments (kind);

CREATE TABLE message_mentions (
    id              INTEGER PRIMARY KEY,
    message_id      INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    mentioned_uid   TEXT    NOT NULL,   -- '-1' means @All
    pos             INTEGER NOT NULL,
    len             INTEGER NOT NULL,
    mention_type    INTEGER,
    UNIQUE (message_id, mentioned_uid, pos)
) STRICT;

CREATE INDEX ix_message_mentions_uid ON message_mentions (mentioned_uid);

-- Reaction events. One Zalo reaction event can target several messages (rMsg[]),
-- giving one row per (event, target). icon '' means the reaction was cleared.
CREATE TABLE reactions (
    id                  INTEGER PRIMARY KEY,
    account_id          INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    conversation_id     INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id          INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    target_msg_id       TEXT    NOT NULL,
    target_cli_msg_id   TEXT,
    reactor_user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reactor_zalo_uid    TEXT    NOT NULL,
    icon                TEXT    NOT NULL,
    reaction_type       INTEGER,
    event_msg_id        TEXT    NOT NULL,
    reacted_at          INTEGER NOT NULL,
    raw_json            TEXT    NOT NULL,
    created_at          INTEGER NOT NULL,
    UNIQUE (account_id, event_msg_id, target_msg_id)
) STRICT;

CREATE INDEX ix_reactions_message ON reactions (message_id);
CREATE INDEX ix_reactions_target  ON reactions (account_id, target_msg_id);

-- Edits / undo (recall) / deletes. The original content is copied here before the
-- message row is changed, so history is never lost.
CREATE TABLE message_events (
    id                      INTEGER PRIMARY KEY,
    account_id              INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    conversation_id         INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id              INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    event_type              TEXT    NOT NULL CHECK (event_type IN ('undo', 'edit', 'delete')),
    target_msg_id           TEXT    NOT NULL,
    target_cli_msg_id       TEXT,
    actor_zalo_uid          TEXT,
    event_msg_id            TEXT    NOT NULL,
    previous_content_text   TEXT,
    previous_content_json   TEXT,
    occurred_at             INTEGER NOT NULL,
    raw_json                TEXT    NOT NULL,
    created_at              INTEGER NOT NULL,
    UNIQUE (account_id, event_type, event_msg_id)
) STRICT;

CREATE INDEX ix_message_events_message ON message_events (message_id);
CREATE INDEX ix_message_events_target  ON message_events (account_id, target_msg_id);

-- Non-message realtime events (group_event, friend_event) kept as an append-only log.
CREATE TABLE zalo_events (
    id              INTEGER PRIMARY KEY,
    account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    category        TEXT    NOT NULL CHECK (category IN ('group', 'friend')),
    event_type      TEXT    NOT NULL,
    act             TEXT,
    zalo_thread_id  TEXT,
    is_self         INTEGER NOT NULL CHECK (is_self IN (0, 1)),
    occurred_at     INTEGER NOT NULL,
    dedupe_key      TEXT    NOT NULL,
    raw_json        TEXT    NOT NULL,
    created_at      INTEGER NOT NULL,
    UNIQUE (account_id, dedupe_key)
) STRICT;

CREATE INDEX ix_zalo_events_thread ON zalo_events (account_id, zalo_thread_id, occurred_at);

-- Resumable checkpoints, one row per (account, scope), e.g. 'friends', 'group_history:<id>'.
CREATE TABLE sync_state (
    account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    scope           TEXT    NOT NULL,
    status          TEXT    NOT NULL CHECK (status IN ('pending', 'running', 'done', 'error')),
    cursor_json     TEXT,
    items_done      INTEGER NOT NULL DEFAULT 0,
    last_error      TEXT,
    started_at      INTEGER,
    finished_at     INTEGER,
    updated_at      INTEGER NOT NULL,
    PRIMARY KEY (account_id, scope)
) STRICT;

-- One row per sync / listen run, for auditing and `stats`.
CREATE TABLE sync_runs (
    id              INTEGER PRIMARY KEY,
    account_id      INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    command         TEXT    NOT NULL CHECK (command IN ('sync', 'listen')),
    status          TEXT    NOT NULL CHECK (status IN ('running', 'done', 'error', 'stopped')),
    started_at      INTEGER NOT NULL,
    finished_at     INTEGER,
    summary_json    TEXT,
    error           TEXT,
    -- process that owns a 'running' row and its last sign of life, to detect stale rows
    pid             INTEGER,
    heartbeat_at    INTEGER,
    -- 1 for a `sync --phone-sync` run: it opens its own web listener, so `listen` must wait
    phone_sync      INTEGER NOT NULL DEFAULT 0 CHECK (phone_sync IN (0, 1))
) STRICT;

CREATE INDEX ix_sync_runs_account_started ON sync_runs (account_id, started_at DESC);

-- Full-text search over message text.
-- unicode61 + remove_diacritics 2 folds Vietnamese tone marks (á, ầ, ữ ...), but 'đ' is a
-- separate letter in Unicode (U+0111) and is NOT folded, so the triggers below index
-- replace(replace(text, 'đ', 'd'), 'Đ', 'D'). Queries must apply the same fold
-- (foldForSearch() in src/repositories/queryRepository.ts does). rowid = messages.id.
CREATE VIRTUAL TABLE messages_fts USING fts5(
    body,
    tokenize = 'unicode61 remove_diacritics 2'
);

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
