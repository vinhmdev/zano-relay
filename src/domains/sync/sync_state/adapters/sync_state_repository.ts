import type { Db } from "../../../../core/database/database_adapter.ts";
import type { SyncState, SyncStatus } from "../models/sync_state_model.ts";

type Row = Record<string, unknown>;

/** Owns `sync_state`: resumable checkpoints. */
export class SyncStateRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  get<C = unknown>(accountId: number, scope: string): SyncState<C> | null {
    const r = this.db.prepare("SELECT * FROM sync_state WHERE account_id = ? AND scope = ?").get(accountId, scope) as Row | undefined;
    if (!r) return null;
    return {
      scope: String(r.scope),
      status: r.status as SyncStatus,
      checkpoint: typeof r.cursor_json === "string" ? (JSON.parse(r.cursor_json) as C) : null,
      itemsDone: Number(r.items_done),
      lastError: (r.last_error as string | null) ?? null,
      startedAt: (r.started_at as number | null) ?? null,
      finishedAt: (r.finished_at as number | null) ?? null,
      updatedAt: Number(r.updated_at),
    };
  }

  /** Upsert a sync state. `checkpoint: undefined` keeps the stored checkpoint (column cursor_json, KV-04). */
  set(accountId: number, scope: string, patch: { status: SyncStatus; checkpoint?: unknown; itemsDelta?: number; error?: string | null }): void {
    const t = this.now();
    const checkpointJson = patch.checkpoint === undefined ? undefined : patch.checkpoint === null ? null : JSON.stringify(patch.checkpoint);
    this.db.prepare(`
      INSERT INTO sync_state (account_id, scope, status, cursor_json, items_done, last_error, started_at, finished_at, updated_at)
      VALUES (:acc, :scope, :status, :checkpoint, :delta, :err, CASE WHEN :status = 'running' THEN :t END, CASE WHEN :status = 'done' THEN :t END, :t)
      ON CONFLICT (account_id, scope) DO UPDATE SET
        status      = :status,
        cursor_json = CASE WHEN :keep_checkpoint = 1 THEN sync_state.cursor_json ELSE :checkpoint END,
        items_done  = sync_state.items_done + :delta,
        last_error  = :err,
        started_at  = CASE WHEN :status = 'running' AND sync_state.status <> 'running' THEN :t ELSE sync_state.started_at END,
        finished_at = CASE WHEN :status = 'done' THEN :t ELSE sync_state.finished_at END,
        updated_at  = :t`).run({
      acc: accountId, scope, status: patch.status, checkpoint: checkpointJson ?? null, keep_checkpoint: checkpointJson === undefined ? 1 : 0,
      delta: patch.itemsDelta ?? 0, err: patch.error ?? null, t,
    });
  }

  list(accountId: number): SyncState[] {
    const rows = this.db.prepare("SELECT scope FROM sync_state WHERE account_id = ? ORDER BY scope").all(accountId) as Row[];
    return rows.map((r) => this.get(accountId, String(r.scope))).filter((x): x is SyncState => x !== null);
  }
}
