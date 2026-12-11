-- 0009: which range a phone sync covered, and which run a phone sync request started (ADR-0009, QA df55bfe #4).
-- sync_runs.phone_since_ms: start of a phone sync's range (0 = all history), written when the run starts; NULL for
-- other syncs and for phone syncs recorded before this migration. phone_sync_requests.run_id: the sync_runs row the
-- request started (set when the run starts), so the page lists a failed request once, with its run or on its own.
ALTER TABLE sync_runs ADD COLUMN phone_since_ms INTEGER;
ALTER TABLE phone_sync_requests ADD COLUMN run_id INTEGER;
