import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Message } from "../models/message_model.ts";
import type { MessageUndo } from "../models/message_undo_model.ts";

type Row = Record<string, unknown>;

/** Owns `message_events`: edits and undos, each keeping the content as it was before. */
export class MessageEventRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  /** A content change on a stored message (same msgId, new text): the previous content is kept. */
  recordEdit(accountId: number, conversationId: number, messageId: number, m: Message, previousText: string, previousJson: string | null, raw: string, at: number): void {
    this.db.prepare(`
      INSERT INTO message_events (account_id, conversation_id, message_id, event_type, target_msg_id, target_cli_msg_id,
                                  actor_zalo_uid, event_msg_id, previous_content_text, previous_content_json, occurred_at, raw_json, created_at)
      VALUES (?, ?, ?, 'edit', ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (account_id, event_type, event_msg_id) DO NOTHING`).run(
      accountId, conversationId, messageId, m.msgId, m.cliMsgId, m.senderUid, `edit:${m.msgId}:${at}`,
      previousText, previousJson, at, raw, at);
  }

  /**
   * Record an undo (recall). The original content is copied into message_events before the
   * message is soft-deleted (is_deleted = 1); the text itself stays in messages so it
   * remains searchable/exportable. If the message is not stored yet the event waits
   * and MessageRepository links it when the message arrives.
   */
  recordUndo(accountId: number, conversationId: number, u: MessageUndo): boolean {
    let target = this.db.prepare("SELECT id, content_text, content_json FROM messages WHERE account_id = ? AND msg_id = ?")
      .get(accountId, u.targetMsgId) as Row | undefined;
    if (!target && u.targetCliMsgId) {
      target = this.db.prepare("SELECT id, content_text, content_json FROM messages WHERE account_id = ? AND conversation_id = ? AND cli_msg_id = ? ORDER BY id DESC LIMIT 1")
        .get(accountId, conversationId, u.targetCliMsgId);
    }
    const res = this.db.prepare(`
      INSERT INTO message_events (account_id, conversation_id, message_id, event_type, target_msg_id, target_cli_msg_id, actor_zalo_uid,
                                  event_msg_id, previous_content_text, previous_content_json, occurred_at, raw_json, created_at)
      VALUES (?, ?, ?, 'undo', ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (account_id, event_type, event_msg_id) DO NOTHING`).run(
      accountId, conversationId, target ? Number(target.id) : null, u.targetMsgId, u.targetCliMsgId, u.actorUid, u.eventMsgId,
      (target?.content_text as string | null | undefined) ?? null, (target?.content_json as string | null | undefined) ?? null,
      u.occurredAt, JSON.stringify(u.raw), this.now());
    if (target) {
      this.db.prepare("UPDATE messages SET is_deleted = 1, deleted_at = COALESCE(deleted_at, ?), updated_at = ? WHERE id = ?")
        .run(u.occurredAt, this.now(), Number(target.id));
    }
    return Number(res.changes) > 0;
  }
}
