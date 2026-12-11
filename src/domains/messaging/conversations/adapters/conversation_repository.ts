import type { Db } from "../../../../core/database/database_adapter.ts";
import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import type { Conversation } from "../models/conversation_model.ts";

type Row = Record<string, unknown>;

/**
 * Display name: read-only join with users / chat_groups (docs/known-violations.md KV-05). A 1-1 conversation not linked
 * to its contact row still takes the name of the contact with its Zalo id; the Zalo id is the last resort.
 */
const SELECT_CONVERSATION = `
  SELECT c.id, c.account_id, c.thread_type, c.zalo_thread_id, c.user_id, c.group_id, c.last_message_at,
         COALESCE(c.title, u.display_name, u.zalo_name, g.name,
                  (SELECT COALESCE(x.display_name, x.zalo_name) FROM users x
                   WHERE c.thread_type = 'user' AND x.account_id = c.account_id AND x.zalo_uid = c.zalo_thread_id),
                  c.zalo_thread_id) AS name
  FROM conversations c
  LEFT JOIN users u ON u.id = c.user_id
  LEFT JOIN chat_groups g ON g.id = c.group_id`;

const toConversation = (r: Row): Conversation => ({
  id: Number(r.id),
  accountId: Number(r.account_id),
  threadType: String(r.thread_type) as ThreadType,
  zaloThreadId: String(r.zalo_thread_id),
  name: String(r.name),
  contactId: r.user_id === null ? null : Number(r.user_id),
  groupId: r.group_id === null ? null : Number(r.group_id),
  lastMessageAt: r.last_message_at === null ? null : Number(r.last_message_at),
});

/** Owns `conversations`: one row per 1-1 or group thread of an account. */
export class ConversationRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  ensureConversation(accountId: number, threadType: ThreadType, zaloThreadId: string, link: { contactId?: number; groupId?: number }, title: string | null): number {
    const t = this.now();
    const row = this.db.prepare(`
      INSERT INTO conversations (account_id, thread_type, zalo_thread_id, user_id, group_id, title, created_at, updated_at)
      VALUES (:acc, :type, :tid, :uid, :gid, :title, :t, :t)
      ON CONFLICT (account_id, zalo_thread_id, thread_type) DO UPDATE SET
        user_id    = COALESCE(excluded.user_id, conversations.user_id),
        group_id   = COALESCE(excluded.group_id, conversations.group_id),
        title      = COALESCE(excluded.title, conversations.title),
        updated_at = CASE WHEN excluded.title IS NOT conversations.title AND excluded.title IS NOT NULL THEN excluded.updated_at ELSE conversations.updated_at END
      RETURNING id`).get({
      acc: accountId, type: threadType, tid: zaloThreadId,
      uid: threadType === "user" ? (link.contactId ?? null) : null,
      gid: threadType === "group" ? (link.groupId ?? null) : null,
      title, t,
    }) as Row;
    return Number(row.id);
  }

  touchConversation(conversationId: number, sentAt: number): void {
    this.db.prepare(`UPDATE conversations SET last_message_at = MAX(COALESCE(last_message_at, 0), ?) WHERE id = ?`).run(sentAt, conversationId);
  }

  /** Internal id (short number) or zalo_thread_id. Read-only join with users/chat_groups for the title (see docs/known-violations.md). */
  findConversation(ref: string): Row | null {
    const select = `SELECT c.*, COALESCE(c.title, u.display_name, g.name, c.zalo_thread_id) AS display_title
      FROM conversations c LEFT JOIN users u ON u.id = c.user_id LEFT JOIN chat_groups g ON g.id = c.group_id`;
    // short numeric refs are internal ids; Zalo ids are 15+ digits
    if (/^\d{1,11}$/.test(ref)) {
      const byId = this.db.prepare(`${select} WHERE c.id = ?`).get(Number(ref));
      if (byId) return byId;
    }
    const rows = this.db.prepare(`${select} WHERE c.zalo_thread_id = ?`).all(ref);
    if (rows.length > 1) throw new Error(`Có ${rows.length} hội thoại trùng zalo_thread_id ${ref}; hãy dùng id nội bộ.`);
    return rows[0] ?? null;
  }

  /** Busiest conversations. Read-only join with users/chat_groups/messages (see docs/known-violations.md). */
  listTopConversations(limit = 10): Row[] {
    return this.db.prepare(`
      SELECT c.id, c.thread_type, c.zalo_thread_id,
             COALESCE(c.title, u.display_name, g.name, c.zalo_thread_id) AS title,
             COUNT(m.id) AS messages, MAX(m.sent_at) AS last_message_at
      FROM conversations c
      LEFT JOIN users u ON u.id = c.user_id
      LEFT JOIN chat_groups g ON g.id = c.group_id
      LEFT JOIN messages m ON m.conversation_id = c.id
      GROUP BY c.id
      ORDER BY messages DESC, last_message_at DESC
      LIMIT ?`).all(limit);
  }

  getConversation(id: number): Conversation | null {
    const r = this.db.prepare(`${SELECT_CONVERSATION} WHERE c.id = ?`).get(id) as Row | undefined;
    return r ? toConversation(r) : null;
  }

  conversationsByZaloThreadId(zaloThreadId: string): Conversation[] {
    return (this.db.prepare(`${SELECT_CONVERSATION} WHERE c.zalo_thread_id = ? ORDER BY c.id`).all(zaloThreadId) as Row[]).map(toConversation);
  }

  /** Every conversation (for name matching), newest activity first. */
  allConversations(threadType?: ThreadType): Conversation[] {
    const where = threadType ? "WHERE c.thread_type = ?" : "";
    const rows = this.db.prepare(`${SELECT_CONVERSATION} ${where} ORDER BY COALESCE(c.last_message_at, 0) DESC, c.id DESC`)
      .all(...(threadType ? [threadType] : [])) as Row[];
    return rows.map(toConversation);
  }

  /** One page, newest activity first; `after` is the last row of the previous page. */
  listConversations(limit: number, after: { lastMessageAt: number; id: number } | null, threadType?: ThreadType): Conversation[] {
    const conds: string[] = [];
    const args: Array<string | number> = [];
    if (threadType) {
      conds.push("c.thread_type = ?");
      args.push(threadType);
    }
    if (after) {
      conds.push("(COALESCE(c.last_message_at, 0) < ? OR (COALESCE(c.last_message_at, 0) = ? AND c.id < ?))");
      args.push(after.lastMessageAt, after.lastMessageAt, after.id);
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const rows = this.db.prepare(`${SELECT_CONVERSATION} ${where} ORDER BY COALESCE(c.last_message_at, 0) DESC, c.id DESC LIMIT ?`)
      .all(...args, limit) as Row[];
    return rows.map(toConversation);
  }
}
