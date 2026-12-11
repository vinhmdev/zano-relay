/** Which pull a run was: an account sync, a phone sync (`sync --phone-sync`, the page's phone sync) or a listener run. */
export type SyncRunKind = "sync" | "phone_sync" | "listen";

/** The newest run of one kind, and when that kind last finished well (MCP `get_archive_coverage`). From `sync_runs`. */
export interface LatestSyncRun {
  kind: SyncRunKind;
  id: number;
  status: "running" | "done" | "error" | "stopped";
  startedAt: number;
  finishedAt: number | null;
  /** last sign of life of a running run; a running run without one for RUN_STALE_MS is dead */
  heartbeatAt: number | null;
  error: string | null;
  /** when a run of this kind last ended `done`, or null */
  lastDoneAt: number | null;
}
