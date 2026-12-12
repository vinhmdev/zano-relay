import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Attachment } from "../models/attachment_model.ts";
import type { StoredAttachment } from "../models/stored_attachment_model.ts";
import { SqlValueService } from "../../../../core/database/sql_value_service.ts";

type Row = Record<string, unknown>;

/** Read-only join with `messages` for account, conversation and time (docs/known-violations.md KV-05). */
const SELECT_ATTACHMENT = `
  SELECT a.message_id, a.ordinal, m.account_id, m.conversation_id, m.sent_at, a.kind, a.url, a.hd_url, a.thumb_url,
         a.file_name, a.file_ext, a.file_size, a.width, a.height
  FROM attachments a JOIN messages m ON m.id = a.message_id`;

const { textOrNull: str, intOrNull: int } = SqlValueService;

const toStoredAttachment = (r: Row): StoredAttachment => ({
  messageId: Number(r.message_id), ordinal: Number(r.ordinal), accountId: Number(r.account_id), conversationId: Number(r.conversation_id),
  sentAt: Number(r.sent_at), kind: String(r.kind), url: str(r.url), hdUrl: str(r.hd_url), thumbUrl: str(r.thumb_url),
  fileName: str(r.file_name), fileExt: str(r.file_ext), fileSize: int(r.file_size), width: int(r.width), height: int(r.height),
});

/** Owns `attachments`. */
export class AttachmentRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  /** Upsert a message's attachments by ordinal; a missing value never erases a known one. */
  replaceAttachments(messageId: number, attachments: Attachment[]): void {
    const t = this.now();
    const stmt = this.db.prepare(`
      INSERT INTO attachments (message_id, ordinal, kind, url, thumb_url, hd_url, file_name, file_ext, file_size,
                               width, height, duration_ms, checksum, raw_json, created_at, updated_at)
      VALUES (:mid, :ord, :kind, :url, :thumb, :hd, :name, :ext, :size, :w, :h, :dur, :sum, :raw, :t, :t)
      ON CONFLICT (message_id, ordinal) DO UPDATE SET
        kind = excluded.kind, url = COALESCE(excluded.url, attachments.url), thumb_url = COALESCE(excluded.thumb_url, attachments.thumb_url),
        hd_url = COALESCE(excluded.hd_url, attachments.hd_url), file_name = COALESCE(excluded.file_name, attachments.file_name),
        file_ext = COALESCE(excluded.file_ext, attachments.file_ext), file_size = COALESCE(excluded.file_size, attachments.file_size),
        width = COALESCE(excluded.width, attachments.width), height = COALESCE(excluded.height, attachments.height),
        duration_ms = COALESCE(excluded.duration_ms, attachments.duration_ms), checksum = COALESCE(excluded.checksum, attachments.checksum),
        raw_json = excluded.raw_json, updated_at = excluded.updated_at`);
    for (const a of attachments) {
      stmt.run({
        mid: messageId, ord: a.ordinal, kind: a.kind, url: a.url, thumb: a.thumbUrl, hd: a.hdUrl, name: a.fileName, ext: a.fileExt,
        size: a.fileSize, w: a.width, h: a.height, dur: a.durationMs, sum: a.checksum, raw: JSON.stringify(a.raw), t,
      });
    }
  }

  getAttachment(messageId: number, ordinal: number): StoredAttachment | null {
    const r = this.db.prepare(`${SELECT_ATTACHMENT} WHERE a.message_id = ? AND a.ordinal = ?`).get(messageId, ordinal) as Row | undefined;
    return r ? toStoredAttachment(r) : null;
  }

  attachmentsOfMessage(messageId: number): StoredAttachment[] {
    return (this.db.prepare(`${SELECT_ATTACHMENT} WHERE a.message_id = ? ORDER BY a.ordinal`).all(messageId) as Row[]).map(toStoredAttachment);
  }

  /** Newest first; `kinds` limits to those attachment kinds. */
  listAttachments(opts: {
    conversationId?: number | null; messageId?: number | null; kinds?: readonly string[] | null; since?: number | null; until?: number | null; limit: number; offset: number;
    /** conversations hidden from agents ("Ẩn khỏi agent"): their attachments are left out */
    hiddenConversationIds?: readonly number[];
  }): StoredAttachment[] {
    const conds: string[] = [];
    const args: Array<string | number> = [];
    if (opts.hiddenConversationIds?.length) { conds.push("m.conversation_id NOT IN (SELECT value FROM json_each(?))"); args.push(JSON.stringify(opts.hiddenConversationIds)); }
    if (opts.conversationId) { conds.push("m.conversation_id = ?"); args.push(opts.conversationId); }
    if (opts.messageId) { conds.push("a.message_id = ?"); args.push(opts.messageId); }
    if (opts.since) { conds.push("m.sent_at >= ?"); args.push(opts.since); }
    if (opts.until) { conds.push("m.sent_at < ?"); args.push(opts.until); }
    if (opts.kinds && opts.kinds.length) { conds.push(`a.kind IN (${opts.kinds.map(() => "?").join(", ")})`); args.push(...opts.kinds); }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    return (this.db.prepare(`${SELECT_ATTACHMENT} ${where} ORDER BY m.sent_at DESC, a.message_id DESC, a.ordinal LIMIT ? OFFSET ?`)
      .all(...args, opts.limit, opts.offset) as Row[]).map(toStoredAttachment);
  }
}
