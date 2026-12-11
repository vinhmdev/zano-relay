export type SyncStatus = "pending" | "running" | "done" | "error";

/** A resumable checkpoint, one per (account, scope), e.g. 'friends', 'group_history:<id>'. Stored in `sync_state`. */
export interface SyncState<C = unknown> {
  scope: string;
  status: SyncStatus;
  /** the resume value of this scope (column cursor_json, KV-04) */
  checkpoint: C | null;
  itemsDone: number;
  lastError: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  updatedAt: number;
}
