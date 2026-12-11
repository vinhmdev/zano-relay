import type { Db } from "../../../../core/database/database_adapter.ts";
import type { ZaloEvent } from "../models/zalo_event_model.ts";

/** Owns `zalo_events` (append-only log of group / friend events). */
export class ZaloEventRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  /** Returns true when the event row was new (dedupe on dedupe_key). */
  insertZaloEvent(accountId: number, e: ZaloEvent): boolean {
    const res = this.db.prepare(`
      INSERT INTO zalo_events (account_id, category, event_type, act, zalo_thread_id, is_self, occurred_at, dedupe_key, raw_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (account_id, dedupe_key) DO NOTHING`).run(
      accountId, e.category, e.eventType, e.act, e.zaloThreadId, e.isSelf ? 1 : 0, e.occurredAt, e.dedupeKey, JSON.stringify(e.raw), this.now());
    return Number(res.changes) > 0;
  }
}
