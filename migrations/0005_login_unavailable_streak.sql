-- 0005: consecutive daemon runs whose login could not reach Zalo (identity/session, ADR-0004 §7).
-- At most one row (id = 1): the current streak. A successful login, or a run that learns the session is
-- dead, deletes it. A failure more than an hour after the previous one starts a new streak. Past the
-- threshold (LoginFailureService) the daemon opens a session incident with reason 'login_unavailable',
-- so the owner is told once, and between runs it waits longer and longer before logging in again.
CREATE TABLE login_unavailable_streak (
    id              INTEGER PRIMARY KEY CHECK (id = 1),
    failures        INTEGER NOT NULL CHECK (failures >= 1),
    first_failed_at INTEGER NOT NULL,
    last_failed_at  INTEGER NOT NULL
) STRICT;
