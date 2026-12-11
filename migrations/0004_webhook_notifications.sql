-- 0004: webhook notifications (notification/webhook, ADR-0004).
--   1. notification_batches  new messages of one conversation waiting for their debounce window to close,
--                            and the newest message time already notified (the watermark for catch-up)
--   2. webhook_deliveries    the outbox: one notification per row until it is delivered or failed
--   3. session_incidents     one row per session loss (login failed, Zalo Web opened elsewhere, kicked,
--                            Zalo unreachable at login for too long),
--                            so the owner gets one notification per incident, not one per reconnect or restart
--
-- No row ever holds message content or the webhook URL: payloads carry ids, counts and times
-- (plus the conversation name), and the URL is read from config.yaml at delivery time.

-- ---------- 1. notification_batches ----------
-- One row per conversation that ever had a notified message. The pending_* columns describe the open
-- batch (pending_count = 0: no open batch); the ingest hook adds to it, the delivery loop turns it into a
-- webhook_deliveries row once the conversation has been quiet for notify.debounce_seconds, or at the
-- latest 2 x debounce_seconds after its first message.
CREATE TABLE notification_batches (
    conversation_id     INTEGER PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    account_id          INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    -- sent_at of the newest message already notified (0 before the first notification); a caught-up
    -- message at or before it is covered by that notification (ADR-0004 §4)
    notified_through_at INTEGER NOT NULL,
    pending_count       INTEGER NOT NULL DEFAULT 0 CHECK (pending_count >= 0),
    -- messages.id range and newest sent_at of the open batch (NULL when pending_count = 0)
    first_message_id    INTEGER,
    last_message_id     INTEGER,
    last_sent_at        INTEGER,
    -- some message of the open batch @mentions the account
    mentions_self       INTEGER NOT NULL DEFAULT 0 CHECK (mentions_self IN (0, 1)),
    -- local clock: when the batch's first and latest message were stored
    first_seen_at       INTEGER,
    last_seen_at        INTEGER,
    updated_at          INTEGER NOT NULL
) STRICT;

-- the delivery loop lists open batches every second, oldest first (NotificationBatchRepository.openBatches)
CREATE INDEX ix_notification_batches_open ON notification_batches (first_seen_at, conversation_id) WHERE pending_count > 0;

-- ---------- 2. webhook_deliveries ----------
CREATE TABLE webhook_deliveries (
    id               INTEGER PRIMARY KEY,
    -- stable id sent in the payload so the receiver can drop duplicates, e.g. 'zalo.messages:9:12-14'
    delivery_id      TEXT    NOT NULL UNIQUE,
    event            TEXT    NOT NULL CHECK (event IN ('zalo.messages', 'zalo.session_lost')),
    -- NULL for a session loss before any account logged in
    account_id       INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
    conversation_id  INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    -- the JSON body, fixed when the row is created (retries send the same bytes)
    payload_json     TEXT    NOT NULL,
    -- cancelled: no longer true before it could be sent (a session_lost whose incident is over)
    status           TEXT    NOT NULL CHECK (status IN ('pending', 'delivered', 'failed', 'cancelled')),
    attempts         INTEGER NOT NULL DEFAULT 0,
    -- when the next attempt may start; a claimed row is pushed past its request timeout first, so two
    -- processes never send the same row at once
    next_attempt_at  INTEGER NOT NULL,
    last_http_status INTEGER,
    -- redacted; never contains the URL
    last_error       TEXT,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL,
    finished_at      INTEGER
) STRICT;

CREATE INDEX ix_webhook_deliveries_due ON webhook_deliveries (status, next_attempt_at);

-- ---------- 3. session_incidents ----------
-- At most one open row (resolved_at IS NULL), enforced in code inside BEGIN IMMEDIATE. Resolved when the
-- listener connects again after a successful login.
CREATE TABLE session_incidents (
    id          INTEGER PRIMARY KEY,
    -- login_unavailable: the daemon's logins could not reach Zalo for too long (0005, ADR-0004 §7)
    reason      TEXT    NOT NULL CHECK (reason IN ('no_session', 'login_failed', 'duplicate_connection', 'kicked', 'login_unavailable')),
    opened_at   INTEGER NOT NULL,
    resolved_at INTEGER
) STRICT;
