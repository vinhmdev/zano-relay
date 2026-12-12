import type { Db } from "../../../../core/database/database_adapter.ts";
import type { MessageSearchFilter } from "../models/message_search_filter_model.ts";

type Row = Record<string, unknown>;

/**
 * Full-text search over `messages_fts` (owned by this feature). Read-only join with
 * conversations / users / chat_groups for display names (see docs/known-violations.md).
 */
export class MessageSearchRepository {
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  /** `fts` is an FTS5 MATCH expression built by SearchQueryService.toFtsQuery (never raw user text). */
  searchMessages(fts: string, limit = 20, includeUndone = true, opts: MessageSearchFilter = {}): Row[] {
    return this.db.prepare(`
      SELECT m.id, m.sent_at, c.thread_type, m.conversation_id, m.sender_zalo_uid, m.is_self, m.kind,
             COALESCE(c.title, cu.display_name, cg.name, c.zalo_thread_id) AS conversation,
             COALESCE(u.display_name, m.sender_zalo_uid) AS sender, m.content_text, m.is_deleted AS is_undone
      FROM messages_fts f
      JOIN messages m ON m.id = f.rowid
      JOIN conversations c ON c.id = m.conversation_id
      LEFT JOIN users cu ON cu.id = c.user_id
      LEFT JOIN chat_groups cg ON cg.id = c.group_id
      LEFT JOIN users u ON u.id = m.sender_user_id
      WHERE messages_fts MATCH :q ${includeUndone ? "" : "AND m.is_deleted = 0"}
        AND (:conv IS NULL OR m.conversation_id = :conv)
        AND (:type IS NULL OR c.thread_type = :type)
        AND (:sender IS NULL OR m.sender_zalo_uid = :sender)
        AND (:since IS NULL OR m.sent_at >= :since)
        AND (:until IS NULL OR m.sent_at < :until)
        AND m.conversation_id NOT IN (SELECT value FROM json_each(:hidden))
      ORDER BY ${opts.order === "newest" ? "" : "bm25(messages_fts), "}m.sent_at DESC, m.id DESC
      LIMIT :limit OFFSET :offset`).all({
      q: fts, limit, offset: opts.offset ?? 0, conv: opts.conversationId ?? null, type: opts.threadType ?? null,
      sender: opts.senderZaloUid ?? null, since: opts.since ?? null, until: opts.until ?? null,
      hidden: JSON.stringify(opts.hiddenConversationIds ?? []),
    });
  }
}
