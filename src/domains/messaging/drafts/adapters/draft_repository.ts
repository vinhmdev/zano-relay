import type { Db } from "../../../../core/database/database_adapter.ts";
import { SqlValueService } from "../../../../core/database/sql_value_service.ts";
import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import { DRAFT_LIMITS, type CloudNoticeStatus, type Draft, type DraftDecidedVia, type DraftDiscardReason, type DraftStatus, type DraftTriggerKind } from "../models/draft_model.ts";

type Row = Record<string, unknown>;
const { textOrNull, intOrNull } = SqlValueService;

/**
 * A pending draft past expires_at reads as expired, and a draft stuck in `sending` (DRAFT_LIMITS.stuckSendingMs) as
 * failed, everywhere, even before closeDue wrote it down (a read-only server never writes).
 */
const EFFECTIVE_STATUS = `CASE WHEN status = 'pending' AND expires_at <= :now THEN 'expired'
  WHEN status = 'sending' AND updated_at <= :now - ${DRAFT_LIMITS.stuckSendingMs} THEN 'failed' ELSE status END`;

const parseMentions = (v: unknown): string[] => {
  try {
    const parsed: unknown = JSON.parse(String(v));
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

const toDraft = (r: Row): Draft => ({
  id: Number(r.id), accountId: Number(r.account_id), conversationId: intOrNull(r.conversation_id), threadType: String(r.thread_type) as ThreadType,
  zaloThreadId: String(r.zalo_thread_id), targetLabel: String(r.target_label), status: String(r.effective_status ?? r.status) as DraftStatus,
  text: String(r.text), originalText: String(r.original_text), mentions: parseMentions(r.mentions_json),
  quoteMessageId: intOrNull(r.quote_message_id), inResponseToMessageId: intOrNull(r.in_response_to_message_id),
  triggerKind: String(r.trigger_kind) as DraftTriggerKind, reason: textOrNull(r.reason), clientLabel: textOrNull(r.client_label),
  version: Number(r.version), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), expiresAt: Number(r.expires_at),
  shortCode: String(r.short_code), cloudNoticeStatus: String(r.cloud_notice_status) as CloudNoticeStatus, cloudMsgId: textOrNull(r.cloud_msg_id),
  cloudCliMsgId: textOrNull(r.cloud_cli_msg_id), cloudNoticeAt: intOrNull(r.cloud_notice_at), cloudNoticeSeenMessageId: intOrNull(r.cloud_notice_seen_message_id), cloudReplyMsgId: textOrNull(r.cloud_reply_msg_id), sendAfter: intOrNull(r.send_after),
  decidedAt: intOrNull(r.decided_at), decidedVia: textOrNull(r.decided_via) as DraftDecidedVia | null,
  discardReason: textOrNull(r.discard_reason) as DraftDiscardReason | null, discardNote: textOrNull(r.discard_note), sendAttemptId: intOrNull(r.send_attempt_id),
});

/** What a new draft is made of; the repository adds status, version and times. */
export interface DraftInsert {
  accountId: number;
  conversationId: number;
  threadType: ThreadType;
  zaloThreadId: string;
  targetLabel: string;
  text: string;
  mentions: string[];
  quoteMessageId: number | null;
  inResponseToMessageId: number | null;
  reason: string | null;
  clientLabel: string | null;
  expiresAt: number;
  shortCode: string;
  /** how it came about: a 1-1 chat, a tag of the owner in a group, or a group message judged to need him */
  triggerKind: DraftTriggerKind;
}

/** The columns a state change may set; every change also bumps version and updated_at. */
export interface DraftChange {
  status?: DraftStatus;
  text?: string;
  originalText?: string;
  mentions?: string[];
  decidedAt?: number | null;
  decidedVia?: DraftDecidedVia | null;
  discardReason?: DraftDiscardReason | null;
  discardNote?: string | null;
  sendAttemptId?: number | null;
  cloudNoticeStatus?: CloudNoticeStatus;
  cloudMsgId?: string | null;
  cloudCliMsgId?: string | null;
  cloudNoticeAt?: number | null;
  cloudNoticeSeenMessageId?: number | null;
  cloudReplyMsgId?: string | null;
  sendAfter?: number | null;
}

/** Which drafts a list returns. Statuses are effective ones (an expired pending draft is `expired`). */
export interface DraftListFilter {
  statuses: readonly DraftStatus[] | null;
  conversationId: number | null;
  /** `asc`: oldest first (open drafts); `desc`: newest first (closed drafts) */
  order: "asc" | "desc";
  /** keyset: ids after (asc) or before (desc) this one */
  afterId: number | null;
  limit: number;
  /** conversations hidden from agents ("Ẩn khỏi agent"): their drafts are left out */
  hiddenConversationIds?: readonly number[];
}

const CHANGE_COLUMNS: Record<keyof DraftChange, string> = {
  status: "status", text: "text", originalText: "original_text", mentions: "mentions_json", decidedAt: "decided_at", decidedVia: "decided_via",
  discardReason: "discard_reason", discardNote: "discard_note", sendAttemptId: "send_attempt_id", cloudNoticeStatus: "cloud_notice_status",
  cloudMsgId: "cloud_msg_id", cloudCliMsgId: "cloud_cli_msg_id", cloudNoticeAt: "cloud_notice_at", cloudNoticeSeenMessageId: "cloud_notice_seen_message_id", cloudReplyMsgId: "cloud_reply_msg_id", sendAfter: "send_after",
};

/** Owns `drafts`: the drafts agents propose and what became of each. */
export class DraftRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  /** Every draft is an agent's send_message the conversation's mode held back (created_via; MCP has no create_draft since 14/12). */
  insert(d: DraftInsert): Draft {
    const t = this.now();
    const r = this.db.prepare(`
      INSERT INTO drafts (account_id, conversation_id, thread_type, zalo_thread_id, target_label, status, text, original_text, mentions_json,
                          quote_message_id, in_response_to_message_id, reason, client_label, created_at, updated_at, expires_at, short_code, trigger_kind,
                          created_via)
      VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'send_message') RETURNING *`).get(
      d.accountId, d.conversationId, d.threadType, d.zaloThreadId, d.targetLabel, d.text, d.text, JSON.stringify(d.mentions),
      d.quoteMessageId, d.inResponseToMessageId, d.reason, d.clientLabel, t, t, d.expiresAt, d.shortCode, d.triggerKind) as Row;
    return toDraft(r);
  }

  get(id: number): Draft | null {
    const r = this.db.prepare(`SELECT *, ${EFFECTIVE_STATUS} AS effective_status FROM drafts WHERE id = :id`).get({ id, now: this.now() }) as Row | undefined;
    return r ? toDraft(r) : null;
  }

  list(f: DraftListFilter): Draft[] {
    const statuses = f.statuses === null ? null : JSON.stringify(f.statuses);
    const rows = this.db.prepare(`
      SELECT *, ${EFFECTIVE_STATUS} AS effective_status FROM drafts
      WHERE (:statuses IS NULL OR ${EFFECTIVE_STATUS} IN (SELECT value FROM json_each(:statuses)))
        AND (:conv IS NULL OR conversation_id = :conv)
        AND (conversation_id IS NULL OR conversation_id NOT IN (SELECT value FROM json_each(:hidden)))
        AND (:after IS NULL OR (CASE WHEN :asc = 1 THEN id > :after ELSE id < :after END))
      ORDER BY CASE WHEN :asc = 1 THEN id END ASC, id DESC
      LIMIT :limit`).all({
      statuses, conv: f.conversationId, after: f.afterId, asc: f.order === "asc" ? 1 : 0, limit: f.limit, now: this.now(),
      hidden: JSON.stringify(f.hiddenConversationIds ?? []),
    }) as Row[];
    return rows.map(toDraft);
  }

  /** Pending drafts not yet expired (the header's and the overview's count). */
  countPending(): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM drafts WHERE status = 'pending' AND expires_at > ?").get(this.now()) as Row).n);
  }

  countPendingInThread(accountId: number, threadType: ThreadType, zaloThreadId: string): number {
    return Number((this.db.prepare(`SELECT COUNT(*) AS n FROM drafts
      WHERE account_id = ? AND thread_type = ? AND zalo_thread_id = ? AND status = 'pending' AND expires_at > ?`)
      .get(accountId, threadType, zaloThreadId, this.now()) as Row).n);
  }

  /** Close every pending draft of one conversation as discarded (`reason`); returns how many. */
  discardPendingInThread(accountId: number, threadType: ThreadType, zaloThreadId: string, reason: DraftDiscardReason, decidedVia: DraftDecidedVia): number {
    const t = this.now();
    return Number(this.db.prepare(`UPDATE drafts SET status = 'discarded', discard_reason = ?, decided_at = ?, decided_via = ?, version = version + 1, updated_at = ?
      WHERE account_id = ? AND thread_type = ? AND zalo_thread_id = ? AND status = 'pending'`)
      .run(reason, t, decidedVia, t, accountId, threadType, zaloThreadId).changes);
  }

  countCreatedSince(accountId: number, sinceMs: number): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM drafts WHERE account_id = ? AND created_at > ?").get(accountId, sinceMs) as Row).n);
  }

  openShortCodes(accountId: number): Set<string> {
    const rows = this.db.prepare("SELECT short_code FROM drafts WHERE account_id = ? AND status IN ('pending', 'approved', 'sending')").all(accountId) as Row[];
    return new Set(rows.map((r) => String(r.short_code)));
  }

  /**
   * Pending drafts that need a notice: none yet, or one that did not go out (`failed`) at least `retryAfterMs` ago, so a
   * passing refusal (the listener reconnecting, Zalo down) is tried again while the draft is open.
   */
  listWaitingForNotice(accountId: number, retryAfterMs: number): Draft[] {
    return this.selectWhere(`account_id = :account AND status = 'pending' AND expires_at > :now
      AND (cloud_notice_status = 'none' OR (cloud_notice_status = 'failed' AND cloud_notice_at <= :retryBefore)) ORDER BY id`,
    { account: accountId, retryBefore: this.now() - retryAfterMs });
  }

  /** Drafts whose notice (or digest) is the Cloud message with this msgId or cliMsgId: one, or several for a digest. */
  listByCloudMessage(accountId: number, msgId: string | null, cliMsgId: string | null): Draft[] {
    if (msgId === null && cliMsgId === null) return [];
    return this.selectWhere("account_id = :account AND ((:msg IS NOT NULL AND cloud_msg_id = :msg) OR (:cli IS NOT NULL AND cloud_cli_msg_id = :cli)) ORDER BY id",
      { account: accountId, msg: msgId, cli: cliMsgId });
  }

  /**
   * The draft a short code names: the open one, else the newest closed one with that code made in the last `withinMs`
   * (a code is unique among open drafts only, ADR-0007 §7.2).
   */
  findByShortCode(accountId: number, shortCode: string, withinMs: number): Draft | null {
    const open = this.selectWhere("account_id = :account AND short_code = :code AND status IN ('pending', 'approved', 'sending') AND NOT (status = 'pending' AND expires_at <= :now)",
      { account: accountId, code: shortCode });
    if (open[0]) return open[0];
    return this.selectWhere("account_id = :account AND short_code = :code AND created_at > :since ORDER BY id DESC LIMIT 1",
      { account: accountId, code: shortCode, since: this.now() - withinMs })[0] ?? null;
  }

  /** Whether any notice or digest went out at or after `sinceMs` (a command typed without a quote then gets a hint, not silence). */
  hasNoticeSince(accountId: number, sinceMs: number): boolean {
    return this.db.prepare("SELECT 1 FROM drafts WHERE account_id = ? AND cloud_notice_status IN ('sent', 'digest') AND cloud_notice_at >= ? LIMIT 1")
      .get(accountId, sinceMs) !== undefined;
  }

  /** Pending drafts not yet expired, oldest first. */
  listPending(accountId: number): Draft[] {
    return this.selectWhere("account_id = :account AND status = 'pending' AND expires_at > :now ORDER BY id", { account: accountId });
  }

  /** When the last digest went out, or null. */
  lastDigestAt(accountId: number): number | null {
    const r = this.db.prepare("SELECT MAX(cloud_notice_at) AS at FROM drafts WHERE account_id = ? AND cloud_notice_status = 'digest'").get(accountId) as Row;
    return intOrNull(r.at);
  }

  /**
   * Record that a draft's notice (or the digest naming it) went out, only if the draft is still at `version` and pending.
   * Bookkeeping: the version does not change, so the owner's page keeps working on what it shows. False when the draft
   * changed meanwhile (the agent edited it: its new text gets a notice of its own).
   */
  markNotice(id: number, version: number, notice: { status: "sent" | "digest" | "failed"; msgId: string | null; at: number; seenMessageId: number | null }): boolean {
    const r = this.db.prepare(`UPDATE drafts SET cloud_notice_status = ?, cloud_msg_id = ?, cloud_cli_msg_id = NULL, cloud_notice_at = ?,
      cloud_notice_seen_message_id = ? WHERE id = ? AND version = ? AND status = 'pending'`)
      .run(notice.status, notice.msgId, notice.at, notice.seenMessageId, id, version);
    return Number(r.changes) === 1;
  }

  /**
   * Notice and digest posts that went out since `sinceMs` (one per distinct Cloud message; a draft whose notice came
   * again counts its latest only), for the notice cap.
   */
  countNoticePostsSince(accountId: number, sinceMs: number): number {
    return Number((this.db.prepare(`SELECT COUNT(DISTINCT cloud_msg_id) AS n FROM drafts WHERE account_id = ?
      AND cloud_notice_status IN ('sent', 'digest') AND cloud_msg_id IS NOT NULL AND cloud_notice_at > ?`).get(accountId, sinceMs) as Row).n);
  }

  /** Forget the notices of the account's pending drafts (Cloud unlinked): each gets a new one once Cloud is linked again. */
  forgetNotices(accountId: number): void {
    this.db.prepare(`UPDATE drafts SET cloud_notice_status = 'none', cloud_msg_id = NULL, cloud_cli_msg_id = NULL, cloud_notice_at = NULL,
      cloud_notice_seen_message_id = NULL WHERE account_id = ? AND status = 'pending'`).run(accountId);
  }

  private selectWhere(where: string, params: Record<string, string | number | null>): Draft[] {
    const rows = this.db.prepare(`SELECT *, ${EFFECTIVE_STATUS} AS effective_status FROM drafts WHERE ${where}`).all({ ...params, now: this.now() }) as Row[];
    return rows.map(toDraft);
  }

  /**
   * Write down what EFFECTIVE_STATUS reads: pending drafts past expires_at become `expired`, drafts stuck in `sending`
   * become `failed` (a send turned into a draft does this before it counts or inserts). A send that really took longer than
   * stuckSendingMs then finds the draft no longer `sending` and leaves it `failed`: the safe side, as `failed` already
   * tells the owner the message may have arrived (its send_attempts row holds the real outcome).
   */
  closeDue(): number {
    const t = this.now();
    const expired = this.db.prepare(`UPDATE drafts SET status = 'expired', decided_at = expires_at, decided_via = 'expiry', version = version + 1, updated_at = ?
                                     WHERE status = 'pending' AND expires_at <= ?`).run(t, t).changes;
    const failed = this.db.prepare(`UPDATE drafts SET status = 'failed', decided_at = ?, version = version + 1, updated_at = ?
                                    WHERE status = 'sending' AND updated_at <= ?`).run(t, t, t - DRAFT_LIMITS.stuckSendingMs).changes;
    return Number(expired) + Number(failed);
  }

  /**
   * Apply a change only if the draft still has `expectedVersion` and one of `fromStatuses`; true when it did. Every
   * change bumps version, so a reader holding an older version loses (409 on the page, an error for the agent).
   */
  change(id: number, expectedVersion: number, fromStatuses: readonly DraftStatus[], c: DraftChange): boolean {
    const sets: string[] = [];
    const values: Record<string, string | number | null> = { id, version: expectedVersion, now: this.now(), from: JSON.stringify(fromStatuses) };
    for (const [key, column] of Object.entries(CHANGE_COLUMNS) as Array<[keyof DraftChange, string]>) {
      if (!(key in c)) continue;
      const v = c[key];
      sets.push(`${column} = :${key}`);
      values[key] = Array.isArray(v) ? JSON.stringify(v) : (v ?? null);
    }
    const r = this.db.prepare(`UPDATE drafts SET ${[...sets, "version = version + 1", "updated_at = :now"].join(", ")}
      WHERE id = :id AND version = :version AND status IN (SELECT value FROM json_each(:from))
        AND NOT (status = 'pending' AND expires_at <= :now)`).run(values);
    return Number(r.changes) === 1;
  }
}
