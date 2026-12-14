import type { Db } from "../../../../core/database/database_adapter.ts";
import { SqlValueService } from "../../../../core/database/sql_value_service.ts";

type Row = Record<string, unknown>;

/** How long a post is kept: the notice cap looks back one hour. */
const KEEP_MS = 24 * 3_600_000;

/**
 * Owns `cloud_notice_posts` (migration 0014): every notice and digest that went out to "Cloud của tôi", so the notice
 * cap (ADR-0007 "Cloud review, as built") counts each post once, however the drafts changed since.
 */
export class CloudNoticePostRepository {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** A notice or digest went out at `at`; posts older than a day are dropped. */
  record(accountId: number, kind: "notice" | "digest", at: number): void {
    this.db.prepare("INSERT INTO cloud_notice_posts (account_id, kind, posted_at) VALUES (?, ?, ?)").run(accountId, kind, at);
    this.db.prepare("DELETE FROM cloud_notice_posts WHERE account_id = ? AND posted_at < ?").run(accountId, at - KEEP_MS);
  }

  /** Notices and digests posted after `sinceMs`. */
  countSince(accountId: number, sinceMs: number): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM cloud_notice_posts WHERE account_id = ? AND posted_at > ?")
      .get(accountId, sinceMs) as Row).n);
  }

  /** When the last digest went out, or null. */
  lastDigestAt(accountId: number): number | null {
    const r = this.db.prepare("SELECT MAX(posted_at) AS at FROM cloud_notice_posts WHERE account_id = ? AND kind = 'digest'").get(accountId) as Row;
    return SqlValueService.intOrNull(r.at);
  }
}
