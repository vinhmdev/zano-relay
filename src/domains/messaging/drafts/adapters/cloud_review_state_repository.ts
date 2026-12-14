import type { Db } from "../../../../core/database/database_adapter.ts";
import { SqlValueService } from "../../../../core/database/sql_value_service.ts";

type Row = Record<string, unknown>;

/** The link code waiting to be typed in "Cloud của tôi", if any. */
export interface CloudLinkRequest {
  code: string;
  requestedAt: number;
}

/**
 * Owns `cloud_review_state`, per account: the link code the owner types in "Cloud của tôi" to link it (ADR-0007 §7.2),
 * and the last Cloud message the daemon looked at (§7.3), so each owner reply is acted on once, across restarts.
 */
export class CloudReviewStateRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  /** messages.id of the last Cloud message looked at, or null before the first look. */
  cursor(accountId: number): number | null {
    const r = this.db.prepare("SELECT last_message_id FROM cloud_review_state WHERE account_id = ?").get(accountId) as Row | undefined;
    return r ? SqlValueService.intOrNull(r.last_message_id) : null;
  }

  setCursor(accountId: number, lastMessageId: number): void {
    this.db.prepare(`INSERT INTO cloud_review_state (account_id, last_message_id, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (account_id) DO UPDATE SET last_message_id = excluded.last_message_id, updated_at = excluded.updated_at`)
      .run(accountId, lastMessageId, this.now());
  }

  linkRequest(accountId: number): CloudLinkRequest | null {
    const r = this.db.prepare("SELECT link_code, link_requested_at FROM cloud_review_state WHERE account_id = ?").get(accountId) as Row | undefined;
    if (!r || typeof r.link_code !== "string" || r.link_requested_at === null) return null;
    return { code: r.link_code, requestedAt: Number(r.link_requested_at) };
  }

  /**
   * Start a link request unless one is open: store `code` and, as the point to read the owner's notes from, the cursor
   * `afterMessageId`. Atomic, so the page and the daemon asking at once agree on one code. Returns the open request.
   */
  openLinkRequest(accountId: number, request: CloudLinkRequest, afterMessageId: number): CloudLinkRequest {
    this.db.prepare(`INSERT INTO cloud_review_state (account_id, link_code, link_requested_at, last_message_id, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (account_id) DO UPDATE SET link_code = excluded.link_code, link_requested_at = excluded.link_requested_at,
      last_message_id = excluded.last_message_id, updated_at = excluded.updated_at WHERE cloud_review_state.link_code IS NULL`)
      .run(accountId, request.code, request.requestedAt, afterMessageId, this.now());
    return this.linkRequest(accountId) ?? request;
  }

  /** The link is made: no open request, and Cloud messages are read after `lastMessageId` (the owner's note). */
  closeLinkRequest(accountId: number, lastMessageId: number): void {
    this.db.prepare("UPDATE cloud_review_state SET link_code = NULL, link_requested_at = NULL, last_message_id = ?, updated_at = ? WHERE account_id = ?")
      .run(lastMessageId, this.now(), accountId);
  }
}
