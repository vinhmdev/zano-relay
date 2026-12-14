import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Message, MessageSource } from "../models/message_model.ts";
import type { MessageTranscriptRow } from "../models/message_transcript_row_model.ts";
import type { StoredMessage } from "../models/stored_message_model.ts";
import { MessageEventRepository } from "./message_event_repository.ts";
import { SqlValueService } from "../../../../core/database/sql_value_service.ts";
import type { ConversationCoverage } from "../models/conversation_coverage_model.ts";
import type { ConversationActivity } from "../models/conversation_activity_model.ts";
import type { MessageRangeQuery } from "../models/message_range_query_model.ts";
import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";

const { textOrNull } = SqlValueService;

type Row = Record<string, unknown>;

export interface UpsertMessageResult {
  id: number;
  inserted: boolean;
  /** an existing row actually changed (identical re-deliveries are not counted) */
  updated: boolean;
  edited: boolean;
  /** the payload was applied (new row, or a changed payload from an equal-or-higher-ranked source) */
  applied: boolean;
}

/**
 * Fidelity of each source. Listener and cloud-history payloads are the full zca-js
 * message objects; old_messages is the same shape but replayed; phone sync is a lossy
 * protobuf (numeric msgType, content as a JSON string, sender sometimes unresolved).
 */
const SOURCE_RANK: Record<MessageSource, number> = { listen: 3, cloud_history: 3, old_messages: 2, phone_sync: 1, sent: 0 };
/** Payloads from different families differ in format, so a content difference across families is not an edit. */
const family = (s: string): "sync" | "zalo" | "local" => (s === "phone_sync" ? "sync" : s === "sent" ? "local" : "zalo");

/** Columns compared to decide whether an upsert really changed the row. */
const SNAPSHOT_COLS = `sender_user_id, sender_zalo_uid, cli_msg_id, msg_type, kind, content_text, content_json, quote_msg_id,
  quote_cli_msg_id, quote_sender_uid, quote_text, sent_at, ttl, content_source, raw_json, is_deleted`;

/** Owns `messages`, `message_mentions` and `messages_fts` (kept by triggers); links `reactions` / `message_events` rows to messages. */
export class MessageRepository {
  private readonly db: Db;
  private readonly now: () => number;
  private readonly events: MessageEventRepository;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
    this.events = new MessageEventRepository(db, now);
  }

  /**
   * Phone sync reports some messages with msgId "0"; they are stored as `cli:<sender>:<cliMsgId>`.
   * When the same message later arrives with its real global id (listener / cloud history),
   * the placeholder row is renamed to the real id, so the normal upsert (with source ranking)
   * updates it instead of inserting a second row. The reverse order (real id first, then a
   * phone-sync copy without one) reuses the real id. Matched on (account, conversation,
   * cli_msg_id, sender); ix_messages_cli serves the lookup.
   */
  private reconcileCliKey(accountId: number, conversationId: number, m: Message): Message {
    if (m.cliMsgId === null) return m;
    const placeholder = m.msgId.startsWith("cli:");
    const twin = this.db.prepare(`
      SELECT id, msg_id FROM messages
      WHERE account_id = :acc AND cli_msg_id = :cli AND conversation_id = :conv
        AND (msg_id LIKE 'cli:%') = :want_placeholder
        AND (sender_zalo_uid IS :sender OR sender_zalo_uid IS NULL OR :sender IS NULL)
      ORDER BY id LIMIT 1`).get({ acc: accountId, cli: m.cliMsgId, conv: conversationId, want_placeholder: placeholder ? 0 : 1, sender: m.senderUid }) as Row | undefined;
    if (!twin) return m;
    if (placeholder) return { ...m, msgId: String(twin.msg_id) };
    const taken = this.db.prepare("SELECT 1 FROM messages WHERE account_id = ? AND msg_id = ?").get(accountId, m.msgId);
    if (!taken) this.db.prepare("UPDATE messages SET msg_id = ? WHERE id = ?").run(m.msgId, Number(twin.id));
    return m;
  }

  private snapshot(id: number): string {
    return JSON.stringify(this.db.prepare(`SELECT ${SNAPSHOT_COLS} FROM messages WHERE id = ?`).get(id));
  }

  /**
   * Idempotent on (account_id, msg_id).
   * - The payload-derived fields (msg_type, kind, sent_at, content, raw_json) are
   *   replaced only when the incoming source ranks at least as high as the one that backs the
   *   row now (SOURCE_RANK), so a lossy phone-sync copy never degrades a listener/cloud row.
   * - `source` (first writer) never changes; a recalled message is never un-deleted or rewritten.
   * - A content change is recorded as an 'edit' (previous content kept) only when both payloads
   *   come from the same mapper family, so format differences between families are not edits.
   * - `updated_at` moves and `updated` is true only when a column really changed.
   * - A phone-sync message without a global id is keyed `cli:<sender>:<cliMsgId>`; it and the
   *   same message with its real id are one row (see reconcileCliKey).
   * - `applied` tells the caller to store the payload's attachments too (media/attachments).
   */
  upsertMessage(accountId: number, conversationId: number, senderContactId: number | null, input: Message): UpsertMessageResult {
    const t = this.now();
    const m = this.reconcileCliKey(accountId, conversationId, input);
    const prev = this.db.prepare("SELECT id, content_text, content_json, is_deleted, content_source, raw_json FROM messages WHERE account_id = ? AND msg_id = ?")
      .get(accountId, m.msgId);
    const raw = JSON.stringify(m.raw);
    const prevSource = prev ? String(prev.content_source) : null;
    // identical payload (any source) → nothing to apply; lower-ranked source → keep what we have
    const apply = !prev || (Number(prev.is_deleted) === 0 && prev.raw_json !== raw
      && SOURCE_RANK[m.source] >= SOURCE_RANK[prevSource as MessageSource]);
    const before = prev ? this.snapshot(Number(prev.id)) : null;

    const row = this.db.prepare(`
      INSERT INTO messages (account_id, conversation_id, sender_user_id, sender_zalo_uid, msg_id, cli_msg_id, msg_type, kind,
                            content_text, content_json, quote_msg_id, quote_cli_msg_id, quote_sender_uid, quote_text,
                            sent_at, is_self, ttl, source, content_source, raw_json, created_at, updated_at)
      VALUES (:acc, :conv, :sender, :sender_uid, :msg_id, :cli, :msg_type, :kind,
              :text, :json, :q_msg, :q_cli, :q_sender, :q_text,
              :sent, :self, :ttl, :source, :source, :raw, :t, :t)
      ON CONFLICT (account_id, msg_id) DO UPDATE SET
        sender_user_id   = COALESCE(messages.sender_user_id, excluded.sender_user_id),
        sender_zalo_uid  = COALESCE(messages.sender_zalo_uid, excluded.sender_zalo_uid),
        cli_msg_id       = COALESCE(messages.cli_msg_id, excluded.cli_msg_id),
        msg_type         = CASE WHEN :apply = 1 THEN excluded.msg_type     ELSE messages.msg_type     END,
        kind             = CASE WHEN :apply = 1 THEN excluded.kind         ELSE messages.kind         END,
        content_text     = CASE WHEN :apply = 1 THEN excluded.content_text ELSE messages.content_text END,
        content_json     = CASE WHEN :apply = 1 THEN excluded.content_json ELSE messages.content_json END,
        sent_at          = CASE WHEN :apply = 1 THEN excluded.sent_at      ELSE messages.sent_at      END,
        raw_json         = CASE WHEN :apply = 1 THEN excluded.raw_json     ELSE messages.raw_json     END,
        content_source   = CASE WHEN :apply = 1 THEN excluded.content_source ELSE messages.content_source END,
        is_self          = MAX(messages.is_self, excluded.is_self),
        quote_msg_id     = COALESCE(messages.quote_msg_id, excluded.quote_msg_id),
        quote_cli_msg_id = COALESCE(messages.quote_cli_msg_id, excluded.quote_cli_msg_id),
        quote_sender_uid = COALESCE(messages.quote_sender_uid, excluded.quote_sender_uid),
        quote_text       = COALESCE(messages.quote_text, excluded.quote_text),
        ttl              = CASE WHEN :apply = 1 THEN COALESCE(excluded.ttl, messages.ttl) ELSE messages.ttl END
      RETURNING id`).get({
      acc: accountId, conv: conversationId, sender: senderContactId, sender_uid: m.senderUid, msg_id: m.msgId, cli: m.cliMsgId,
      msg_type: m.msgType, kind: m.kind, text: m.contentText, json: m.contentJson,
      q_msg: m.quote?.msgId ?? null, q_cli: m.quote?.cliMsgId ?? null, q_sender: m.quote?.senderUid ?? null, q_text: m.quote?.text ?? null,
      sent: m.sentAt, self: m.isSelf ? 1 : 0, ttl: m.ttl, source: m.source, raw, t, apply: apply ? 1 : 0,
    }) as Row;
    const id = Number(row.id);

    let edited = false;
    if (prev && apply && prevSource !== null && family(prevSource) === family(m.source)
      && prev.content_text !== null && m.contentText !== null && prev.content_text !== m.contentText) {
      edited = true;
      this.events.recordEdit(accountId, conversationId, id, m, prev.content_text as string, (prev.content_json as string | null) ?? null, raw, t);
    }

    if (apply) {
      for (const x of m.mentions) {
        this.db.prepare(`INSERT INTO message_mentions (message_id, mentioned_uid, pos, len, mention_type) VALUES (?, ?, ?, ?, ?)
                         ON CONFLICT (message_id, mentioned_uid, pos) DO UPDATE SET len = excluded.len, mention_type = excluded.mention_type`)
          .run(id, x.uid, x.pos, x.len, x.type);
      }
    }
    const updated = before !== null && before !== this.snapshot(id);
    if (updated) this.db.prepare("UPDATE messages SET updated_at = ? WHERE id = ?").run(t, id);
    this.linkMessage(accountId, id, m);
    return { id, inserted: !prev, updated, edited, applied: apply };
  }

  /** Wire references that may have arrived before this message (reply target, reactions, undo). */
  private linkMessage(accountId: number, id: number, m: Message): void {
    if (m.quote?.msgId) {
      this.db.prepare(`UPDATE messages SET reply_to_message_id = (SELECT id FROM messages WHERE account_id = ? AND msg_id = ?)
                       WHERE id = ? AND reply_to_message_id IS NULL`).run(accountId, m.quote.msgId, id);
    }
    // replies stored earlier that quote this message
    this.db.prepare(`UPDATE messages SET reply_to_message_id = ? WHERE account_id = ? AND quote_msg_id = ? AND reply_to_message_id IS NULL AND id <> ?`)
      .run(id, accountId, m.msgId, id);
    this.db.prepare(`UPDATE reactions SET message_id = ? WHERE account_id = ? AND target_msg_id = ? AND message_id IS NULL`).run(id, accountId, m.msgId);
    const undo = this.db.prepare(`SELECT id, occurred_at FROM message_events WHERE account_id = ? AND event_type = 'undo' AND target_msg_id = ? AND message_id IS NULL`)
      .get(accountId, m.msgId) as Row | undefined;
    if (undo) {
      this.db.prepare(`UPDATE message_events SET message_id = ?, previous_content_text = ?, previous_content_json = ? WHERE id = ?`)
        .run(id, m.contentText, m.contentJson, Number(undo.id));
      this.db.prepare(`UPDATE messages SET is_deleted = 1, deleted_at = ? WHERE id = ?`).run(Number(undo.occurred_at), id);
    }
  }

  messageIdByMsgId(accountId: number, msgId: string): number | null {
    const r = this.db.prepare("SELECT id FROM messages WHERE account_id = ? AND msg_id = ?").get(accountId, msgId) as Row | undefined;
    return r ? Number(r.id) : null;
  }

  hasMessage(accountId: number, msgId: string): boolean {
    return this.messageIdByMsgId(accountId, msgId) !== null;
  }

  /** Newest stored msg id per thread type (where listener catch-up starts). */
  latestMsgId(accountId: number, threadType: "user" | "group", source?: string): string | null {
    const r = this.db.prepare(`
      SELECT m.msg_id FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE m.account_id = ? AND c.thread_type = ? AND m.msg_id NOT LIKE 'cli:%' ${source ? "AND m.source = ?" : ""}
      ORDER BY m.sent_at DESC LIMIT 1`).get(...(source ? [accountId, threadType, source] : [accountId, threadType])) as Row | undefined;
    return r ? String(r.msg_id) : null;
  }

  /**
   * When the newest message the listener received was sent (epoch ms), or null when it never received one. Walks the
   * rowid index from the newest row, so it stays cheap on a large table (the config UI polls it, ADR-0008).
   */
  lastListenedAt(): number | null {
    const r = this.db.prepare("SELECT sent_at FROM messages WHERE source = 'listen' ORDER BY id DESC LIMIT 1").get() as Row | undefined;
    return r ? Number(r.sent_at) : null;
  }

  /**
   * The distinct (first source, is_self) pairs of a conversation's messages sent at or after `sentAt`:
   * what else is stored from that moment on (the webhook's catch-up rule, ADR-0004 §4).
   */
  sourcesSentSince(conversationId: number, sentAt: number): Array<{ source: MessageSource; isSelf: boolean }> {
    return (this.db.prepare("SELECT DISTINCT source, is_self FROM messages WHERE conversation_id = ? AND sent_at >= ?").all(conversationId, sentAt) as Row[])
      .map((r) => ({ source: String(r.source) as MessageSource, isSelf: Number(r.is_self) === 1 }));
  }

  /** messages per first source, for stats. */
  countMessagesBySource(): Array<Record<string, unknown>> {
    return this.db.prepare("SELECT source, COUNT(*) AS n FROM messages GROUP BY source ORDER BY n DESC").all();
  }

  /**
   * A conversation's messages in [from, to) for export, with sender name, attachments and reactions.
   * Read-only join with users / attachments / reactions (see docs/known-violations.md).
   */
  listConversationMessages(conversationId: number, from: number | null, to: number | null): MessageTranscriptRow[] {
    return this.db.prepare(`
      SELECT m.id, m.msg_id, m.sent_at, m.sender_zalo_uid,
             COALESCE(u.display_name, u.zalo_name) AS sender_name,
             m.is_self, m.kind, m.msg_type, m.content_text, m.quote_text, m.is_deleted AS is_undone,
             (SELECT json_group_array(json_object('kind', a.kind, 'url', a.url, 'name', a.file_name, 'size', a.file_size))
                FROM attachments a WHERE a.message_id = m.id) AS attachments,
             (SELECT json_group_array(json_object('icon', r.icon, 'by', r.reactor_zalo_uid))
                FROM reactions r WHERE r.message_id = m.id) AS reactions
      FROM messages m
      LEFT JOIN users u ON u.id = m.sender_user_id
      WHERE m.conversation_id = :conv
        AND (:from IS NULL OR m.sent_at >= :from)
        AND (:to   IS NULL OR m.sent_at <  :to)
      ORDER BY m.sent_at, m.id`).all({ conv: conversationId, from, to }) as unknown as MessageTranscriptRow[];
  }

  /**
   * Messages of one conversation for tools, newest first, keyset-paginated by (sent_at, id).
   * Read-only join with users / attachments (docs/known-violations.md KV-05).
   */
  listMessagePage(conversationId: number, opts: { limit: number; before?: { sentAt: number; id: number } | null; since?: number | null; until?: number | null; includeUndone?: boolean }): StoredMessage[] {
    const rows = this.db.prepare(`${SELECT_STORED}
      WHERE m.conversation_id = :conv
        AND (:since IS NULL OR m.sent_at >= :since)
        AND (:until IS NULL OR m.sent_at <  :until)
        AND (:bSent IS NULL OR m.sent_at < :bSent OR (m.sent_at = :bSent AND m.id < :bId))
        AND (:del = 1 OR m.is_deleted = 0)
      ORDER BY m.sent_at DESC, m.id DESC
      LIMIT :limit`).all({
      conv: conversationId, since: opts.since ?? null, until: opts.until ?? null,
      bSent: opts.before?.sentAt ?? null, bId: opts.before?.id ?? null, del: opts.includeUndone === false ? 0 : 1, limit: opts.limit,
    }) as Row[];
    return rows.map(toStoredMessage);
  }

  /**
   * Messages of one account in every conversation (or one) sent in [since, until), keyset-paginated by (sent_at, id) in
   * either order. Served by ix_messages_account_sent (or ix_messages_conversation_sent for one conversation) in index
   * order: no table scan, no sort.
   * Messages without text (e.g. phone-sync msgType 36) are rows like any other. Read-only join with users / attachments
   * (docs/known-violations.md KV-05).
   */
  listMessagesInRange(opts: MessageRangeQuery): StoredMessage[] {
    const newest = opts.order === "newest";
    const rows = this.db.prepare(`${SELECT_STORED}
      ${opts.threadType ? "JOIN conversations c ON c.id = m.conversation_id" : ""}
      WHERE m.account_id = :account AND m.sent_at >= :since AND m.sent_at < :until
        ${opts.conversationId === null ? "" : "AND m.conversation_id = :conv"}
        ${opts.threadType ? "AND c.thread_type = :type" : ""}
        ${opts.senderZaloUid === null ? "" : "AND m.sender_zalo_uid = :sender"}
        ${opts.hiddenConversationIds?.length ? "AND m.conversation_id NOT IN (SELECT value FROM json_each(:hidden))" : ""}
        AND (:del = 1 OR m.is_deleted = 0)
        AND (:aSent IS NULL OR ${newest
    ? "m.sent_at < :aSent OR (m.sent_at = :aSent AND m.id < :aId)"
    : "m.sent_at > :aSent OR (m.sent_at = :aSent AND m.id > :aId)"})
      ORDER BY m.sent_at ${newest ? "DESC" : "ASC"}, m.id ${newest ? "DESC" : "ASC"}
      LIMIT :limit`).all({
      // a next page seeks the index from the cursor instead of re-reading the range from its start
      account: opts.accountId,
      since: opts.after && !newest ? Math.max(opts.since, opts.after.sentAt) : opts.since,
      until: opts.after && newest ? Math.min(opts.until, opts.after.sentAt + 1) : opts.until,
      del: opts.includeUndone ? 1 : 0,
      aSent: opts.after?.sentAt ?? null, aId: opts.after?.id ?? null, limit: opts.limit,
      ...(opts.conversationId === null ? {} : { conv: opts.conversationId }),
      ...(opts.threadType ? { type: opts.threadType } : {}),
      ...(opts.senderZaloUid === null ? {} : { sender: opts.senderZaloUid }),
      ...(opts.hiddenConversationIds?.length ? { hidden: JSON.stringify(opts.hiddenConversationIds) } : {}),
    }) as Row[];
    return rows.map(toStoredMessage);
  }

  /**
   * Per conversation of one account with at least one message sent in [since, until): count, own messages, first and
   * last time; most recently active first. Reads the range through ix_messages_account_sent; read-only join with
   * `conversations` for the thread type (KV-05).
   */
  countMessagesByConversation(accountId: number, since: number, until: number, threadType: ThreadType | null): ConversationActivity[] {
    const rows = this.db.prepare(`
      SELECT m.conversation_id, COUNT(*) AS n, SUM(m.is_self) AS own, MIN(m.sent_at) AS first_at, MAX(m.sent_at) AS last_at
      FROM messages m ${threadType ? "JOIN conversations c ON c.id = m.conversation_id" : ""}
      WHERE m.account_id = :account AND m.sent_at >= :since AND m.sent_at < :until ${threadType ? "AND c.thread_type = :type" : ""}
      GROUP BY m.conversation_id
      ORDER BY last_at DESC, m.conversation_id DESC`).all({ account: accountId, since, until, ...(threadType ? { type: threadType } : {}) }) as Row[];
    return rows.map((r) => ({
      conversationId: Number(r.conversation_id), messageCount: Number(r.n), ownMessageCount: Number(r.own),
      firstMessageAt: Number(r.first_at), lastMessageAt: Number(r.last_at),
    }));
  }

  /** Messages from other people in a conversation sent at or after `sinceMs` (a draft's "N new messages since"). */
  countIncomingSince(conversationId: number, sinceMs: number): number {
    return Number((this.db.prepare(`SELECT COUNT(*) AS n FROM messages
      WHERE conversation_id = ? AND sent_at >= ? AND is_self = 0 AND is_deleted = 0`).get(conversationId, sinceMs) as Row).n);
  }

  /**
   * Messages of a conversation that came after a point: sent at or after `sinceMs`, stored at or after it by the
   * listener, its catch-up or our own send (their time can be earlier: catch-up, or Zalo's clock behind this Mac's; old
   * history a sync stores late is not "new"), or stored after the row `afterId`. From the other side (`isSelf` false), or
   * from the account (its own replies, and what Zano-relay sent there): how many, and the newest of them.
   */
  messagesAfter(conversationId: number, o: { sinceMs: number; afterId: number | null; isSelf: boolean }): { count: number; latest: StoredMessage | null } {
    const where = `m.conversation_id = :conv AND m.is_self = :self AND m.is_deleted = 0
      AND (m.sent_at >= :since OR (m.source IN ('listen', 'old_messages', 'sent') AND m.created_at >= :since) OR (:after IS NOT NULL AND m.id > :after))`;
    const args = { conv: conversationId, self: o.isSelf ? 1 : 0, since: o.sinceMs, after: o.afterId };
    const n = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM messages m WHERE ${where}`).get(args) as Row).n);
    if (n === 0) return { count: 0, latest: null };
    const row = this.db.prepare(`${SELECT_STORED} WHERE ${where} ORDER BY m.sent_at DESC, m.id DESC LIMIT 1`).get(args) as Row | undefined;
    return { count: n, latest: row ? toStoredMessage(row) : null };
  }

  /** How many messages of a conversation, from anyone, were stored after the row `afterId`, whatever their time says. */
  countStoredAfter(conversationId: number, afterId: number): number {
    return Number((this.db.prepare(`SELECT COUNT(*) AS n FROM messages
      WHERE conversation_id = ? AND id > ? AND is_deleted = 0`).get(conversationId, afterId) as Row).n);
  }

  /** Messages of a conversation stored after the row `afterId` (by row id, so history stored late comes too), oldest row first. */
  listMessagesAfterId(conversationId: number, afterId: number, limit: number): StoredMessage[] {
    return (this.db.prepare(`${SELECT_STORED} WHERE m.conversation_id = ? AND m.id > ? ORDER BY m.id LIMIT ?`).all(conversationId, afterId, limit) as Row[])
      .map(toStoredMessage);
  }

  /** The row of a conversation with this msgId or cliMsgId (what a quote names), or null. */
  findInConversation(conversationId: number, msgId: string | null, cliMsgId: string | null): StoredMessage | null {
    if (msgId === null && cliMsgId === null) return null;
    const r = this.db.prepare(`${SELECT_STORED} WHERE m.conversation_id = :conv AND ((:msg IS NOT NULL AND m.msg_id = :msg) OR (:cli IS NOT NULL AND m.cli_msg_id = :cli))
      ORDER BY m.id LIMIT 1`).get({ conv: conversationId, msg: msgId, cli: cliMsgId }) as Row | undefined;
    return r ? toStoredMessage(r) : null;
  }

  /** The account's own messages in 1-1 threads stored after row `afterId` (the owner's notes, to link "Cloud của tôi"). */
  listOwnUserThreadMessagesAfterId(accountId: number, afterId: number, limit: number): StoredMessage[] {
    return (this.db.prepare(`${SELECT_STORED} JOIN conversations c ON c.id = m.conversation_id
      WHERE m.account_id = ? AND m.id > ? AND m.is_self = 1 AND m.is_deleted = 0 AND c.thread_type = 'user' ORDER BY m.id LIMIT ?`)
      .all(accountId, afterId, limit) as Row[]).map(toStoredMessage);
  }

  /** How many messages of a conversation someone other than the account wrote (stored after row `afterId`). */
  countFromOthers(conversationId: number, afterId = 0): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND is_self = 0 AND id > ?").get(conversationId, afterId) as Row).n);
  }

  /** The newest row id of the account's archive, or 0. */
  maxAccountMessageId(accountId: number): number {
    return Number((this.db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE account_id = ?").get(accountId) as Row).id);
  }

  /** The newest row id of a conversation, or 0 when it has none. */
  maxMessageId(conversationId: number): number {
    return Number((this.db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE conversation_id = ?").get(conversationId) as Row).id);
  }

  /** The account's own messages in a conversation sent in [sinceMs, untilMs], not recalled (a draft's "the owner replied himself"). */
  listOwnMessagesBetween(conversationId: number, sinceMs: number, untilMs: number): StoredMessage[] {
    return (this.db.prepare(`${SELECT_STORED} WHERE m.conversation_id = ? AND m.is_self = 1 AND m.is_deleted = 0 AND m.sent_at >= ? AND m.sent_at <= ? ORDER BY m.id`)
      .all(conversationId, sinceMs, untilMs) as Row[]).map(toStoredMessage);
  }

  getStoredMessage(id: number): StoredMessage | null {
    const r = this.db.prepare(`${SELECT_STORED} WHERE m.id = ?`).get(id) as Row | undefined;
    return r ? toStoredMessage(r) : null;
  }

  storedMessagesByMsgId(msgId: string): StoredMessage[] {
    return (this.db.prepare(`${SELECT_STORED} WHERE m.msg_id = ? OR m.cli_msg_id = ? ORDER BY m.id`).all(msgId, msgId) as Row[]).map(toStoredMessage);
  }

  /** Stored messages of a conversation (or, with null, of the whole archive) per first-seen source, with their time span. */
  coverage(conversationId: number | null): ConversationCoverage {
    const rows = this.db.prepare(`SELECT source, COUNT(*) AS n, MIN(sent_at) AS oldest, MAX(sent_at) AS newest
                                  FROM messages WHERE (:conv IS NULL OR conversation_id = :conv) GROUP BY source ORDER BY source`).all({ conv: conversationId }) as Row[];
    const bySource = rows.map((r) => ({ source: String(r.source) as MessageSource, count: Number(r.n), oldestAt: Number(r.oldest), newestAt: Number(r.newest) }));
    return {
      total: bySource.reduce((n, x) => n + x.count, 0),
      oldestAt: bySource.length ? Math.min(...bySource.map((x) => x.oldestAt)) : null,
      newestAt: bySource.length ? Math.max(...bySource.map((x) => x.newestAt)) : null,
      bySource,
    };
  }

  /** The zca-js payload kept in raw_json (quote and mark-read need the original fields). */
  rawPayload(id: number): unknown {
    const r = this.db.prepare("SELECT raw_json FROM messages WHERE id = ?").get(id) as Row | undefined;
    return r ? JSON.parse(String(r.raw_json)) as unknown : null;
  }
}

const SELECT_STORED = `
  SELECT m.id, m.account_id, m.conversation_id, m.msg_id, m.cli_msg_id, m.sender_zalo_uid, COALESCE(u.display_name, u.zalo_name) AS sender_name,
         m.is_self, m.kind, m.msg_type, m.content_text, m.quote_msg_id, m.quote_cli_msg_id, m.quote_text, m.reply_to_message_id, m.sent_at,
         m.is_deleted, m.deleted_at, m.source, m.content_source, m.created_at,
         (SELECT json_group_array(json_object('ordinal', a.ordinal, 'kind', a.kind, 'fileName', a.file_name, 'fileSize', a.file_size,
                                              'hasUrl', json(CASE WHEN COALESCE(a.url, a.hd_url) IS NULL THEN 'false' ELSE 'true' END)))
            FROM attachments a WHERE a.message_id = m.id) AS attachments_json,
         (SELECT json_group_array(json_object('icon', r.icon, 'byZaloUid', r.reactor_zalo_uid, 'at', r.reacted_at))
            FROM reactions r WHERE r.message_id = m.id) AS reactions_json,
         (SELECT json_group_array(json_object('zaloUid', mm.mentioned_uid, 'pos', mm.pos, 'len', mm.len,
                                              'isAll', json(CASE WHEN mm.mentioned_uid = '-1' THEN 'true' ELSE 'false' END),
                                              'name', (SELECT COALESCE(mu.display_name, mu.zalo_name) FROM users mu
                                                       WHERE mu.account_id = m.account_id AND mu.zalo_uid = mm.mentioned_uid)))
            FROM message_mentions mm WHERE mm.message_id = m.id) AS mentions_json
  FROM messages m
  LEFT JOIN users u ON u.id = m.sender_user_id`;

function toStoredMessage(r: Row): StoredMessage {
  const quoted = r.quote_msg_id !== null || r.quote_cli_msg_id !== null || r.quote_text !== null;
  return {
    id: Number(r.id),
    accountId: Number(r.account_id),
    conversationId: Number(r.conversation_id),
    msgId: String(r.msg_id),
    cliMsgId: textOrNull(r.cli_msg_id),
    senderZaloUid: textOrNull(r.sender_zalo_uid),
    senderName: textOrNull(r.sender_name),
    isSelf: Number(r.is_self) === 1,
    kind: String(r.kind) as StoredMessage["kind"],
    msgType: String(r.msg_type),
    contentText: textOrNull(r.content_text),
    quote: quoted ? { msgId: textOrNull(r.quote_msg_id), cliMsgId: textOrNull(r.quote_cli_msg_id), text: textOrNull(r.quote_text) } : null,
    replyToMessageId: r.reply_to_message_id === null ? null : Number(r.reply_to_message_id),
    sentAt: Number(r.sent_at),
    storedAt: Number(r.created_at),
    isUndone: Number(r.is_deleted) === 1, // columns is_deleted / deleted_at keep their names (known-violations KV-04)
    undoneAt: r.deleted_at === null ? null : Number(r.deleted_at),
    source: String(r.source) as StoredMessage["source"],
    contentSource: String(r.content_source) as StoredMessage["contentSource"],
    attachments: JSON.parse(textOrNull(r.attachments_json) ?? "[]") as StoredMessage["attachments"],
    reactions: JSON.parse(textOrNull(r.reactions_json) ?? "[]") as StoredMessage["reactions"],
    mentions: (JSON.parse(textOrNull(r.mentions_json) ?? "[]") as StoredMessage["mentions"]).sort((a, b) => a.pos - b.pos),
  };
}
