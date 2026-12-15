-- 0015: one outbox row per webhook target (notification/webhook, ADR-0007 §10).
--   webhook_deliveries.target_id  which target of webhook_targets.json the row goes to. The table never holds the
--                                 target's URL. Rows queued before this migration belong to the one target there was,
--                                 `notify.webhook_url`, whose id is 'config' before and after its import.
--   UNIQUE (delivery_id, target_id)  the same notification goes once to each target; delivery_id itself, which the
--                                 receiver sees, is unchanged.
-- SQLite cannot drop a UNIQUE column constraint, so the table is rebuilt. Nothing references it.

CREATE TABLE webhook_deliveries_new (
    id               INTEGER PRIMARY KEY,
    -- stable id sent in the payload so the receiver can drop duplicates, e.g. 'zalo.messages:9:12-14'
    delivery_id      TEXT    NOT NULL,
    -- a target_id of webhook_targets.json; no foreign key, the targets live in that file
    target_id        TEXT    NOT NULL,
    event            TEXT    NOT NULL CHECK (event IN ('zalo.messages', 'zalo.session_lost')),
    -- NULL for a session loss before any account logged in
    account_id       INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
    conversation_id  INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    -- the JSON body, fixed when the row is created (retries send the same bytes)
    payload_json     TEXT    NOT NULL,
    -- cancelled: no longer true before it could be sent (a session_lost whose incident is over), or its target is
    -- turned off or deleted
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
    finished_at      INTEGER,
    UNIQUE (delivery_id, target_id)
) STRICT;

INSERT INTO webhook_deliveries_new (id, delivery_id, target_id, event, account_id, conversation_id, payload_json, status, attempts,
                                    next_attempt_at, last_http_status, last_error, created_at, updated_at, finished_at)
SELECT id, delivery_id, 'config', event, account_id, conversation_id, payload_json, status, attempts,
       next_attempt_at, last_http_status, last_error, created_at, updated_at, finished_at
FROM webhook_deliveries;

DROP TABLE webhook_deliveries;
ALTER TABLE webhook_deliveries_new RENAME TO webhook_deliveries;

-- the delivery loop asks every second which targets have due rows, then takes each target's oldest one
CREATE INDEX ix_webhook_deliveries_due ON webhook_deliveries (status, target_id, next_attempt_at);
