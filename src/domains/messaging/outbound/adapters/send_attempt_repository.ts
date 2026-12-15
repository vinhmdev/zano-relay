import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { SqlValueService } from "../../../../core/database/sql_value_service.ts";
import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import type { OutboundAction, ReserveResult, SendAttempt, SendAttemptFilter, SendAttemptInput, SendAttemptStatus, SendLimits, SendOrigin } from "../models/send_attempt_model.ts";

type Row = Record<string, unknown>;
const { textOrNull, intOrNull } = SqlValueService;

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

const toAttempt = (r: Row): SendAttempt => ({
  id: Number(r.id), accountId: intOrNull(r.account_id), action: String(r.action) as OutboundAction, status: String(r.status) as SendAttemptStatus,
  conversationId: intOrNull(r.conversation_id), threadType: textOrNull(r.thread_type) as ThreadType | null, zaloThreadId: textOrNull(r.zalo_thread_id),
  targetLabel: textOrNull(r.target_label), messageId: intOrNull(r.message_id), resultMsgId: textOrNull(r.result_msg_id), reason: textOrNull(r.reason),
  requestJson: String(r.request_json), pid: Number(r.pid), createdAt: Number(r.created_at), finishedAt: intOrNull(r.finished_at),
  origin: String(r.origin) as SendOrigin, draftId: intOrNull(r.draft_id),
});

/** Owns `send_attempts`: the audit trail of every write, and the rate-limit counter shared by all processes. */
export class SendAttemptRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  private insert(input: SendAttemptInput, status: SendAttemptStatus, reason: string | null, t: number): number {
    const r = this.db.prepare(`
      INSERT INTO send_attempts (account_id, action, status, conversation_id, thread_type, zalo_thread_id, target_label, message_id,
                                 reason, request_json, pid, created_at, finished_at, origin, draft_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`).get(
      input.accountId, input.action, status, input.conversationId, input.threadType, input.zaloThreadId, input.targetLabel, input.messageId,
      reason, JSON.stringify(input.request), process.pid, t, status === "pending" ? null : t, input.origin ?? "mcp", input.draftId ?? null) as Row;
    return Number(r.id);
  }

  /** A final attempt that never reaches Zalo (refused, dry_run). */
  record(input: SendAttemptInput, status: "refused" | "dry_run", reason: string | null = null): number {
    return this.insert(input, status, reason, this.now());
  }

  /**
   * Count this account's recent attempts and insert the pending one in the same IMMEDIATE
   * transaction, so concurrent processes cannot both pass the last free slot. Posts to the owner's own "Cloud của tôi"
   * (origin `system`) go to no one else: they neither count against the limits nor are held by them; the Cloud
   * review caps them itself (ADR-0007 §7.2).
   */
  reserve(input: SendAttemptInput, limits: SendLimits): ReserveResult {
    return DatabaseAdapter.transaction(this.db, () => {
      const t = this.now();
      if (input.origin === "system") return { ok: true, attemptId: this.insert(input, "pending", null, t) };
      const count = (sinceMs: number): number => Number((this.db.prepare(`
        SELECT COUNT(*) AS n FROM send_attempts
        WHERE account_id IS ? AND origin != 'system' AND status IN ('pending', 'sent', 'failed') AND created_at > ?`).get(input.accountId, t - sinceMs) as Row).n);
      let reason: string | null = null;
      if (count(MINUTE_MS) >= limits.perMinute) reason = `vượt giới hạn ${limits.perMinute} lần/phút`;
      else if (count(HOUR_MS) >= limits.perHour) reason = `vượt giới hạn ${limits.perHour} lần/giờ`;
      if (reason) return { ok: false, attemptId: this.insert(input, "refused", `rate_limited: ${reason}`, t), reason };
      return { ok: true, attemptId: this.insert(input, "pending", null, t) };
    });
  }

  finish(id: number, status: "sent" | "failed" | "refused", fields: { resultMsgId?: string | null; messageId?: number | null; reason?: string | null } = {}): void {
    this.db.prepare(`UPDATE send_attempts SET status = ?, result_msg_id = ?, message_id = COALESCE(?, message_id), reason = ?, finished_at = ?
                     WHERE id = ? AND status = 'pending'`)
      .run(status, fields.resultMsgId ?? null, fields.messageId ?? null, fields.reason ?? null, this.now(), id);
  }

  /** Which of these Zalo msgIds Zano-relay itself sent (any origin, any process): its own posts, never the owner typing. */
  listOwnResultMsgIds(msgIds: readonly string[]): Set<string> {
    if (msgIds.length === 0) return new Set();
    const rows = this.db.prepare("SELECT DISTINCT result_msg_id FROM send_attempts WHERE result_msg_id IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(msgIds)) as Row[];
    return new Set(rows.map((r) => String(r.result_msg_id)));
  }

  get(id: number): SendAttempt | null {
    const r = this.db.prepare("SELECT * FROM send_attempts WHERE id = ?").get(id) as Row | undefined;
    return r ? toAttempt(r) : null;
  }

  /** Attempts matching every given filter, newest first; `beforeId`: only older ones (the page before ended there). */
  list(f: SendAttemptFilter, beforeId: number | null, limit: number): SendAttempt[] {
    const conditions: string[] = [];
    const values: Array<string | number> = [];
    const add = (sql: string, value: string | number | null): void => {
      if (value === null) return;
      conditions.push(sql);
      values.push(value);
    };
    add("action = ?", f.action);
    add("status = ?", f.status);
    add("origin = ?", f.origin);
    add("conversation_id = ?", f.conversationId);
    add("id < ?", beforeId);
    const where = conditions.length === 0 ? "" : `WHERE ${conditions.join(" AND ")}`;
    return (this.db.prepare(`SELECT * FROM send_attempts ${where} ORDER BY id DESC LIMIT ?`).all(...values, limit) as Row[]).map(toAttempt);
  }

  recent(limit: number): SendAttempt[] {
    return (this.db.prepare("SELECT * FROM send_attempts ORDER BY id DESC LIMIT ?").all(limit) as Row[]).map(toAttempt);
  }
}
