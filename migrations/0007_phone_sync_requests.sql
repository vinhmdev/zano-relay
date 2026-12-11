-- 0007: phone sync requests (sync/phone_sync_requests, ADR-0007 §5).
-- Pulling history from the phone needs the account's single web listener. The config UI never holds it while the
-- daemon runs, so it queues a request here and the daemon runs it over its own listener (run_by 'daemon'). With no
-- daemon on the lease, the UI takes the lease for that one phone sync itself (run_by 'ui'), as `sync --phone-sync`
-- does. A queued request the daemon has not started within 60 s is marked 'error'.
CREATE TABLE phone_sync_requests (
    id            INTEGER PRIMARY KEY,
    account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    since_ms      INTEGER NOT NULL,
    status        TEXT    NOT NULL CHECK (status IN ('queued', 'running', 'done', 'error', 'cancelled')),
    run_by        TEXT    NOT NULL CHECK (run_by IN ('daemon', 'ui')),
    requested_by  TEXT    NOT NULL DEFAULT 'owner_ui' CHECK (requested_by IN ('owner_ui', 'cli')),
    requested_at  INTEGER NOT NULL,
    started_at    INTEGER,
    finished_at   INTEGER,
    -- the process running it (daemon or UI), to fail a 'running' row whose process died
    pid           INTEGER,
    result_json   TEXT,
    reason        TEXT
) STRICT;

-- at most one open request per account
CREATE UNIQUE INDEX ux_phone_sync_requests_open ON phone_sync_requests (account_id) WHERE status IN ('queued', 'running');
CREATE INDEX ix_phone_sync_requests_status ON phone_sync_requests (status, requested_at);
