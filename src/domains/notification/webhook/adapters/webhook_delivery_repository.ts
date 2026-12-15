import type { Db } from "../../../../core/database/database_adapter.ts";
import { SqlValueService } from "../../../../core/database/sql_value_service.ts";
import { CONFIG_TARGET_ID } from "../models/ping_target_model.ts";
import type { WebhookDelivery, WebhookDeliveryInput, WebhookDeliveryStatus, WebhookEvent } from "../models/webhook_delivery_model.ts";

type Row = Record<string, unknown>;
const { intOrNull, textOrNull } = SqlValueService;

/**
 * `webhook_deliveries.delivery_id` is the row's unique key. The target 'config' keeps the plain id, so the statements of
 * v0.1.1 still work on this table (migration 0015); every other target's row adds its target id. Receivers only ever
 * see the plain id.
 */
const rowKey = (deliveryId: string, targetId: string): string => (targetId === CONFIG_TARGET_ID ? deliveryId : `${deliveryId}@${targetId}`);

const deliveryIdOf = (key: string, targetId: string): string => {
  const suffix = `@${targetId}`;
  return targetId !== CONFIG_TARGET_ID && key.endsWith(suffix) ? key.slice(0, -suffix.length) : key;
};

/** SQL: the row is some target's row of the notification `?` (bound twice). The same rule as rowKey. */
const IS_ROW_OF = `delivery_id = CASE target_id WHEN '${CONFIG_TARGET_ID}' THEN ? ELSE ? || '@' || target_id END`;

const toDelivery = (r: Row): WebhookDelivery => ({
  id: Number(r.id), deliveryId: deliveryIdOf(String(r.delivery_id), String(r.target_id)), targetId: String(r.target_id), event: String(r.event) as WebhookEvent, accountId: intOrNull(r.account_id),
  conversationId: intOrNull(r.conversation_id), payloadJson: String(r.payload_json), status: String(r.status) as WebhookDeliveryStatus,
  attempts: Number(r.attempts), nextAttemptAt: Number(r.next_attempt_at), lastHttpStatus: intOrNull(r.last_http_status),
  lastError: textOrNull(r.last_error), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), finishedAt: intOrNull(r.finished_at),
});

/** Owns `webhook_deliveries`, the outbox. Methods that read and then write expect the caller's transaction. */
export class WebhookDeliveryRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  /** Queue a notification for delivery now. Returns false when the target already has a row of this notification. */
  enqueue(input: WebhookDeliveryInput): boolean {
    const t = this.now();
    const r = this.db.prepare(`
      INSERT INTO webhook_deliveries (delivery_id, target_id, event, account_id, conversation_id, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)
      ON CONFLICT (delivery_id) DO NOTHING`).run(rowKey(input.payload.delivery_id, input.targetId), input.targetId, input.payload.event, input.accountId, input.conversationId, JSON.stringify(input.payload), t, t, t);
    return Number(r.changes) === 1;
  }

  /** The targets that have a pending row whose next attempt is due. */
  dueTargetIds(): string[] {
    return (this.db.prepare("SELECT DISTINCT target_id FROM webhook_deliveries WHERE status = 'pending' AND next_attempt_at <= ?").all(this.now()) as Row[])
      .map((r) => String(r.target_id));
  }

  /** The target's oldest pending row whose next attempt is due, if any. */
  nextDue(targetId: string): WebhookDelivery | null {
    const r = this.db.prepare("SELECT * FROM webhook_deliveries WHERE status = 'pending' AND target_id = ? AND next_attempt_at <= ? ORDER BY id LIMIT 1")
      .get(targetId, this.now()) as Row | undefined;
    return r ? toDelivery(r) : null;
  }

  /** Count this attempt and hold the row until `heldUntil`, so no other process picks it up meanwhile. */
  claim(id: number, heldUntil: number): void {
    this.db.prepare("UPDATE webhook_deliveries SET attempts = attempts + 1, next_attempt_at = ?, updated_at = ? WHERE id = ?").run(heldUntil, this.now(), id);
  }

  markDelivered(id: number, httpStatus: number): void {
    const t = this.now();
    this.db.prepare(`UPDATE webhook_deliveries SET status = 'delivered', last_http_status = ?, last_error = NULL, updated_at = ?, finished_at = ?
      WHERE id = ?`).run(httpStatus, t, t, id);
  }

  markRetry(id: number, nextAttemptAt: number, httpStatus: number | null, error: string): void {
    this.db.prepare("UPDATE webhook_deliveries SET next_attempt_at = ?, last_http_status = ?, last_error = ?, updated_at = ? WHERE id = ?")
      .run(nextAttemptAt, httpStatus, error, this.now(), id);
  }

  /**
   * The process stopped in the middle of this attempt (the POST was aborted): give the attempt back
   * and make the row due again, so a shutdown never counts toward max_attempts.
   */
  release(id: number): void {
    const t = this.now();
    this.db.prepare("UPDATE webhook_deliveries SET attempts = MAX(attempts - 1, 0), next_attempt_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'")
      .run(t, t, id);
  }

  markFailed(id: number, httpStatus: number | null, error: string): void {
    const t = this.now();
    this.db.prepare(`UPDATE webhook_deliveries SET status = 'failed', last_http_status = COALESCE(?, last_http_status), last_error = ?, updated_at = ?, finished_at = ?
      WHERE id = ?`).run(httpStatus, error, t, t, id);
  }

  /**
   * Pending rows that are no longer true (session_lost after the session came back: every target's row of that
   * delivery_id) or whose target is off or gone are closed without sending, as `cancelled`: not a failure, so
   * `webhook status` does not report them as a problem. Returns how many.
   */
  cancelPending(which: { deliveryId: string } | { targetId: string } | { id: number }, why: string): number {
    const t = this.now();
    const [where, values] = "deliveryId" in which ? [IS_ROW_OF, [which.deliveryId, which.deliveryId]]
      : "targetId" in which ? ["target_id = ?", [which.targetId]] : ["id = ?", [which.id]];
    return Number(this.db.prepare(`UPDATE webhook_deliveries SET status = 'cancelled', last_error = ?, updated_at = ?, finished_at = ?
      WHERE ${where} AND status = 'pending'`).run(why, t, t, ...values).changes);
  }

  /** Waiting and given-up rows of each target. */
  countByTarget(): Map<string, { pending: number; failed: number }> {
    const rows = this.db.prepare(`SELECT target_id, SUM(status = 'pending') AS pending, SUM(status = 'failed') AS failed
      FROM webhook_deliveries GROUP BY target_id`).all() as Row[];
    return new Map(rows.map((r) => [String(r.target_id), { pending: Number(r.pending), failed: Number(r.failed) }]));
  }

  countByStatus(): Record<WebhookDeliveryStatus, number> {
    const out: Record<WebhookDeliveryStatus, number> = { pending: 0, delivered: 0, failed: 0, cancelled: 0 };
    for (const r of this.db.prepare("SELECT status, COUNT(*) AS n FROM webhook_deliveries GROUP BY status").all() as Row[]) {
      out[String(r.status) as WebhookDeliveryStatus] = Number(r.n);
    }
    return out;
  }

  pendingTimes(): { oldestCreatedAt: number | null; nextAttemptAt: number | null } {
    const r = this.db.prepare("SELECT MIN(created_at) AS oldest, MIN(next_attempt_at) AS next FROM webhook_deliveries WHERE status = 'pending'").get() as Row;
    return { oldestCreatedAt: intOrNull(r.oldest), nextAttemptAt: intOrNull(r.next) };
  }

  lastDeliveredAt(): number | null {
    return intOrNull((this.db.prepare("SELECT MAX(finished_at) AS t FROM webhook_deliveries WHERE status = 'delivered'").get() as Row).t);
  }

  /** The most recently updated row that failed or has a failed attempt behind it. */
  lastProblem(): WebhookDelivery | null {
    const r = this.db.prepare(`SELECT * FROM webhook_deliveries WHERE status = 'failed' OR (status = 'pending' AND last_error IS NOT NULL)
      ORDER BY updated_at DESC, id DESC LIMIT 1`).get() as Row | undefined;
    return r ? toDelivery(r) : null;
  }

  get(id: number): WebhookDelivery | null {
    const r = this.db.prepare("SELECT * FROM webhook_deliveries WHERE id = ?").get(id) as Row | undefined;
    return r ? toDelivery(r) : null;
  }

  /** The waiting rows of one notification, one per target (the session_lost notification of an incident). */
  pendingIds(deliveryId: string): number[] {
    return (this.db.prepare(`SELECT id FROM webhook_deliveries WHERE ${IS_ROW_OF} AND status = 'pending' ORDER BY id`).all(deliveryId, deliveryId) as Row[]).map((r) => Number(r.id));
  }

  /** Finished rows (delivered, failed, cancelled) finished before `before` (retention). Returns how many went. */
  pruneFinished(before: number): number {
    return Number(this.db.prepare("DELETE FROM webhook_deliveries WHERE status IN ('delivered', 'failed', 'cancelled') AND finished_at < ?").run(before).changes);
  }
}
