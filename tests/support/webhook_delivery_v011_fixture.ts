/**
 * The outbox repository of the released v0.1.1, its statements word for word (tag v0.1.1,
 * src/domains/notification/webhook/adapters/webhook_delivery_repository.ts). A listener of that release may still be
 * running when an agent's newer MCP process migrates the database, so these must keep working on the current schema
 * (ADR-0007, "Upgrade on request"). Frozen: never edit it to make a test pass.
 */
import type { Db } from "../../src/core/database/database_adapter.ts";
import { SqlValueService } from "../../src/core/database/sql_value_service.ts";
import type { WebhookDelivery, WebhookDeliveryInput, WebhookDeliveryStatus, WebhookEvent } from "../../src/domains/notification/webhook/models/webhook_delivery_model.ts";

/** v0.1.1 knew no targets. */
type Delivery = Omit<WebhookDelivery, "targetId">;
type DeliveryInput = Omit<WebhookDeliveryInput, "targetId">;
type Row = Record<string, unknown>;
const { intOrNull, textOrNull } = SqlValueService;

const toDelivery = (r: Row): Delivery => ({
  id: Number(r.id), deliveryId: String(r.delivery_id), event: String(r.event) as WebhookEvent, accountId: intOrNull(r.account_id),
  conversationId: intOrNull(r.conversation_id), payloadJson: String(r.payload_json), status: String(r.status) as WebhookDeliveryStatus,
  attempts: Number(r.attempts), nextAttemptAt: Number(r.next_attempt_at), lastHttpStatus: intOrNull(r.last_http_status),
  lastError: textOrNull(r.last_error), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), finishedAt: intOrNull(r.finished_at),
});

/** Owns `webhook_deliveries`, the outbox. Methods that read and then write expect the caller's transaction. */
export class WebhookDeliveryV011 {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  /** Queue a notification for delivery now. Returns false when a row with the same delivery_id exists. */
  enqueue(input: DeliveryInput): boolean {
    const t = this.now();
    const r = this.db.prepare(`
      INSERT INTO webhook_deliveries (delivery_id, event, account_id, conversation_id, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)
      ON CONFLICT (delivery_id) DO NOTHING`).run(input.payload.delivery_id, input.payload.event, input.accountId, input.conversationId, JSON.stringify(input.payload), t, t, t);
    return Number(r.changes) === 1;
  }

  /** The oldest pending row whose next attempt is due, if any. */
  nextDue(): Delivery | null {
    const r = this.db.prepare("SELECT * FROM webhook_deliveries WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY id LIMIT 1").get(this.now()) as Row | undefined;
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
   * A pending row that is no longer true (session_lost after the session came back) is closed without
   * sending, as `cancelled`: not a failure, so `webhook status` does not report it as a problem.
   */
  cancelPending(deliveryId: string, why: string): boolean {
    const t = this.now();
    const r = this.db.prepare(`UPDATE webhook_deliveries SET status = 'cancelled', last_error = ?, updated_at = ?, finished_at = ?
      WHERE delivery_id = ? AND status = 'pending'`).run(why, t, t, deliveryId);
    return Number(r.changes) === 1;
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
  lastProblem(): Delivery | null {
    const r = this.db.prepare(`SELECT * FROM webhook_deliveries WHERE status = 'failed' OR (status = 'pending' AND last_error IS NOT NULL)
      ORDER BY updated_at DESC, id DESC LIMIT 1`).get() as Row | undefined;
    return r ? toDelivery(r) : null;
  }

  /** One row by its delivery_id (the session_lost notification of an incident). */
  getByDeliveryId(deliveryId: string): Delivery | null {
    const r = this.db.prepare("SELECT * FROM webhook_deliveries WHERE delivery_id = ?").get(deliveryId) as Row | undefined;
    return r ? toDelivery(r) : null;
  }

  /** Finished rows (delivered, failed, cancelled) finished before `before` (retention). Returns how many went. */
  pruneFinished(before: number): number {
    return Number(this.db.prepare("DELETE FROM webhook_deliveries WHERE status IN ('delivered', 'failed', 'cancelled') AND finished_at < ?").run(before).changes);
  }
}
