-- 0008: progress of a phone sync request (sync/phone_sync_requests, ADR-0009).
-- A phone sync may now cover any range, all history included, and can run for many minutes. The process running it
-- (daemon or config UI) writes where it stands here at every change (JSON, contract PhoneSyncProgress), so the page
-- can show it while it polls. NULL until the runner reports; kept after the request ends.
ALTER TABLE phone_sync_requests ADD COLUMN progress_json TEXT;
