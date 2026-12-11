-- 0006: session incident reason 'listener_kicked' (notification/webhook, ADR-0004 §7).
-- Another Zalo Web / client holds the account's single web listener: code 3003 (KICKOUT_BY_WORKER) or
-- connections Zalo closes right after they open. The session still works and the listener keeps
-- retrying slowly; the incident ends once a connection stays up (listener.stable_seconds).
-- SQLite cannot change a CHECK in place: the table is rebuilt with the same columns and rows. No foreign
-- key or index refers to session_incidents.
CREATE TABLE session_incidents_new (
    id          INTEGER PRIMARY KEY,
    -- login_unavailable: the daemon's logins could not reach Zalo for too long (0005)
    -- listener_kicked: another client holds the listener; still retrying (0006)
    reason      TEXT    NOT NULL CHECK (reason IN ('no_session', 'login_failed', 'duplicate_connection', 'kicked',
                                                   'login_unavailable', 'listener_kicked')),
    opened_at   INTEGER NOT NULL,
    resolved_at INTEGER
) STRICT;

INSERT INTO session_incidents_new (id, reason, opened_at, resolved_at)
    SELECT id, reason, opened_at, resolved_at FROM session_incidents;

DROP TABLE session_incidents;
ALTER TABLE session_incidents_new RENAME TO session_incidents;
