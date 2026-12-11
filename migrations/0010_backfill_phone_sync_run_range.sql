-- 0010: backfill of 0009 for phone syncs recorded before it (ADR-0009, QA df55bfe N1).
-- A phone sync run started before 0009 has no phone_since_ms, and its request no run_id. The request that started a
-- run is the one of the same account and pid that started at most 5 s before the run (the page or daemon starts the
-- run right after taking the request). Per run the closest such request is taken; a tie, or a request that would
-- serve two runs, is left alone. Only NULL values are filled, so running it again changes nothing.
CREATE TEMP TABLE phone_run_match AS
SELECT r.id AS run_id, q.id AS request_id, q.since_ms AS since_ms, r.started_at - q.started_at AS gap
FROM sync_runs r
JOIN phone_sync_requests q
  ON q.account_id = r.account_id AND q.pid = r.pid
 AND q.started_at IS NOT NULL AND q.started_at <= r.started_at AND r.started_at - q.started_at <= 5000
WHERE r.command = 'sync' AND r.phone_sync = 1 AND r.phone_since_ms IS NULL AND q.run_id IS NULL;

-- the closest request per run; a tie is ambiguous
DELETE FROM phone_run_match WHERE gap > (SELECT MIN(m.gap) FROM phone_run_match m WHERE m.run_id = phone_run_match.run_id);
DELETE FROM phone_run_match WHERE run_id IN (SELECT run_id FROM phone_run_match GROUP BY run_id HAVING COUNT(*) > 1);
DELETE FROM phone_run_match WHERE request_id IN (SELECT request_id FROM phone_run_match GROUP BY request_id HAVING COUNT(*) > 1);

UPDATE sync_runs SET phone_since_ms = (SELECT m.since_ms FROM phone_run_match m WHERE m.run_id = sync_runs.id)
WHERE id IN (SELECT run_id FROM phone_run_match);
UPDATE phone_sync_requests SET run_id = (SELECT m.run_id FROM phone_run_match m WHERE m.request_id = phone_sync_requests.id)
WHERE id IN (SELECT request_id FROM phone_run_match);

DROP TABLE phone_run_match;
