import type { Db } from "../../../../core/database/database_adapter.ts";
import { SqlValueService } from "../../../../core/database/sql_value_service.ts";

type Row = Record<string, unknown>;

/** The account's "Cloud của tôi": the 1-1 thread the owner linked by typing a link code there (ADR-0007 §7.2). */
export interface CloudThread {
  accountId: number;
  zaloThreadId: string;
  linkedMessageId: number | null;
  linkedAt: number;
  /** when the owner confirmed on the page that it is "Cloud của tôi"; null: nothing may be posted there yet */
  confirmedAt: number | null;
}

/**
 * Owns `cloud_threads`. "Cloud của tôi" is a 1-1 thread with a Zalo-owned account whose id is not the account's own
 * uid, so it is learnt once from the owner (LinkCloudThreadUseCase) and kept here: only Zano-relay's own posts (origin
 * `system`) may write to it, and they may write nowhere else.
 */
export class CloudThreadRepository {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  get(accountId: number): CloudThread | null {
    const r = this.db.prepare("SELECT account_id, zalo_thread_id, linked_message_id, linked_at, confirmed_at FROM cloud_threads WHERE account_id = ?")
      .get(accountId) as Row | undefined;
    if (!r) return null;
    return {
      accountId: Number(r.account_id), zaloThreadId: String(r.zalo_thread_id),
      linkedMessageId: SqlValueService.intOrNull(r.linked_message_id), linkedAt: Number(r.linked_at),
      confirmedAt: SqlValueService.intOrNull(r.confirmed_at),
    };
  }

  /** Record the thread the owner's link line was typed in, not yet confirmed. */
  link(accountId: number, zaloThreadId: string, linkedMessageId: number | null, at: number): void {
    this.db.prepare(`INSERT INTO cloud_threads (account_id, zalo_thread_id, linked_message_id, linked_at, confirmed_at) VALUES (?, ?, ?, ?, NULL)
      ON CONFLICT (account_id) DO UPDATE SET zalo_thread_id = excluded.zalo_thread_id, linked_message_id = excluded.linked_message_id,
      linked_at = excluded.linked_at, confirmed_at = NULL`).run(accountId, zaloThreadId, linkedMessageId, at);
  }

  /**
   * The owner confirmed on the page that the linked thread is "Cloud của tôi" (kept if already confirmed). With
   * `linkedAt`, only the link the page showed is confirmed, in the same statement, so a link made meanwhile is not.
   * True when that link is now confirmed.
   */
  confirm(accountId: number, at: number, linkedAt?: number): boolean {
    this.db.prepare(`UPDATE cloud_threads SET confirmed_at = ? WHERE account_id = ? AND confirmed_at IS NULL
      AND (? IS NULL OR linked_at = ?)`).run(at, accountId, linkedAt ?? null, linkedAt ?? null);
    const cloud = this.get(accountId);
    return cloud !== null && cloud.confirmedAt !== null && (linkedAt === undefined || cloud.linkedAt === linkedAt);
  }

  /** Forget the link (the owner's "Bỏ nối" on the page); a new link code is then needed. */
  unlink(accountId: number): void {
    this.db.prepare("DELETE FROM cloud_threads WHERE account_id = ?").run(accountId);
  }

  /** Every account's linked thread (MCP read tools hide them: they are the owner's approval channel). */
  listAll(): CloudThread[] {
    return (this.db.prepare("SELECT account_id FROM cloud_threads ORDER BY account_id").all() as Row[])
      .map((r) => this.get(Number(r.account_id)))
      .filter((c): c is CloudThread => c !== null);
  }
}
