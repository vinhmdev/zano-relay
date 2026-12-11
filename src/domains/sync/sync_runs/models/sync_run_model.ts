/** A live (status 'running') sync or listen run, as seen by another process. Stored in `sync_runs`. */
export interface SyncRun {
  id: number;
  pid: number | null;
  heartbeatAt: number | null;
  /** a `sync --phone-sync` run (the phone resends old messages) */
  phoneSync: boolean;
}

export type SyncRunCommand = "sync" | "listen";
export type SyncRunStatus = "done" | "error" | "stopped";
