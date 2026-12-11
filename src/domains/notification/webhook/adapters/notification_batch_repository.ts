import type { Db } from "../../../../core/database/database_adapter.ts";
import { SqlValueService } from "../../../../core/database/sql_value_service.ts";
import type { NotificationBatch, NotificationBatchEntry } from "../models/notification_batch_model.ts";

type Row = Record<string, unknown>;
const { intOrNull } = SqlValueService;

const toBatch = (r: Row): NotificationBatch => ({
  conversationId: Number(r.conversation_id), accountId: Number(r.account_id), notifiedThroughAt: Number(r.notified_through_at),
  pendingCount: Number(r.pending_count), firstMessageId: intOrNull(r.first_message_id), lastMessageId: intOrNull(r.last_message_id),
  lastSentAt: intOrNull(r.last_sent_at), mentionsSelf: Number(r.mentions_self) === 1,
  firstSeenAt: intOrNull(r.first_seen_at), lastSeenAt: intOrNull(r.last_seen_at),
});

/** Owns `notification_batches`: each conversation's open batch of new messages and its watermark. Callers hold the transaction. */
export class NotificationBatchRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  getBatch(conversationId: number): NotificationBatch | null {
    const r = this.db.prepare("SELECT * FROM notification_batches WHERE conversation_id = ?").get(conversationId) as Row | undefined;
    return r ? toBatch(r) : null;
  }

  /** Add one new message to its conversation's open batch, opening the batch (and the row) when needed. */
  addToBatch(e: NotificationBatchEntry): void {
    const t = this.now();
    this.db.prepare(`
      INSERT INTO notification_batches (conversation_id, account_id, notified_through_at, pending_count, first_message_id, last_message_id,
                                        last_sent_at, mentions_self, first_seen_at, last_seen_at, updated_at)
      VALUES (:conv, :acc, 0, 1, :mid, :mid, :sent, :ms, :t, :t, :t)
      ON CONFLICT (conversation_id) DO UPDATE SET
        pending_count    = pending_count + 1,
        first_message_id = CASE WHEN pending_count = 0 THEN excluded.first_message_id ELSE MIN(first_message_id, excluded.first_message_id) END,
        last_message_id  = CASE WHEN pending_count = 0 THEN excluded.last_message_id ELSE MAX(last_message_id, excluded.last_message_id) END,
        last_sent_at     = CASE WHEN pending_count = 0 THEN excluded.last_sent_at ELSE MAX(last_sent_at, excluded.last_sent_at) END,
        mentions_self    = CASE WHEN pending_count = 0 THEN excluded.mentions_self ELSE MAX(mentions_self, excluded.mentions_self) END,
        first_seen_at    = CASE WHEN pending_count = 0 THEN excluded.first_seen_at ELSE first_seen_at END,
        last_seen_at     = excluded.last_seen_at,
        updated_at       = excluded.updated_at`).run({
      conv: e.conversationId, acc: e.accountId, mid: e.messageId, sent: e.sentAt, ms: e.mentionsSelf ? 1 : 0, t,
    });
  }

  /** Every open batch (pending_count > 0), oldest first. */
  openBatches(): NotificationBatch[] {
    return (this.db.prepare("SELECT * FROM notification_batches WHERE pending_count > 0 ORDER BY first_seen_at, conversation_id").all() as Row[]).map(toBatch);
  }

  countOpenBatches(): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM notification_batches WHERE pending_count > 0").get() as Row).n);
  }

  /** The batch was turned into a delivery: empty it and move the watermark up to its newest message. */
  closeBatch(conversationId: number): void {
    this.db.prepare(`
      UPDATE notification_batches SET
        notified_through_at = MAX(notified_through_at, COALESCE(last_sent_at, 0)),
        pending_count = 0, first_message_id = NULL, last_message_id = NULL, last_sent_at = NULL, mentions_self = 0,
        first_seen_at = NULL, last_seen_at = NULL, updated_at = ?
      WHERE conversation_id = ?`).run(this.now(), conversationId);
  }
}
