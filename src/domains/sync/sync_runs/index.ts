/** sync/sync_runs: audit of sync / listen runs and the pid + heartbeat guard. Owns table `sync_runs`. */
export type { LatestSyncRun, SyncRunKind } from "./models/latest_sync_run_model.ts";
export { RUN_HEARTBEAT_MS, RUN_STALE_MS, SyncRunRepository } from "./adapters/sync_run_repository.ts";
export type { SyncRun } from "./models/sync_run_model.ts";

export const SYNC_RUNS_OWNED_TABLES = ["sync_runs"] as const;
