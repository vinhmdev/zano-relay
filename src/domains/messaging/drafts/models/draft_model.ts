import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";

/**
 * pending → sending → sent | failed (the owner sent it), pending → discarded (the owner, the agent, or by itself),
 * pending → expired (24 h). The owner's "ok" in "Cloud của tôi" claims pending → sending like a send on the page
 * (ADR-0007 "Cloud review, as built"). `approved` is allowed by the table (migration 0011) but never set: the grace
 * period it was for was dropped before release.
 */
export type DraftStatus = "pending" | "approved" | "sending" | "sent" | "failed" | "discarded" | "expired";

/** Who closed a draft: the owner on the page or in "Cloud của tôi", the agent, Zano-relay by itself (`auto`), or expiry. */
export type DraftDecidedVia = "owner_ui" | "owner_zalo" | "mcp" | "auto" | "expiry";

/**
 * Why a draft was discarded. `owner_replied`: the owner answered the conversation himself (ADR-0007 §7.4). `blocked`
 * and `replaced` are kept for per-conversation modes (not built here).
 */
export type DraftDiscardReason = "owner" | "agent" | "owner_replied" | "blocked" | "replaced";

/** What made the agent draft. Every draft is `direct` until group triggers (ADR-0007 §6.5) are built. */
export type DraftTriggerKind = "direct" | "mention" | "needs_answer";

/** A text reply an agent proposes for one conversation; only the owner sends it (ADR-0007 §7). Stored in `drafts`. */
export interface Draft {
  id: number;
  accountId: number;
  /** null when the conversation row was deleted; the target stays (threadType, zaloThreadId) */
  conversationId: number | null;
  threadType: ThreadType;
  zaloThreadId: string;
  /** the conversation's name when the draft was made */
  targetLabel: string;
  status: DraftStatus;
  /** what is (or was) sent; differs from originalText when the owner edited it */
  text: string;
  /** the agent's latest version */
  originalText: string;
  /** mention entries (member name or Zalo uid), each written as "@<entry>" in the text */
  mentions: string[];
  quoteMessageId: number | null;
  inResponseToMessageId: number | null;
  triggerKind: DraftTriggerKind;
  reason: string | null;
  clientLabel: string | null;
  version: number;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  shortCode: string;
  /** `none` until the daemon posts it to "Cloud của tôi"; `digest` when it went out in a digest (no notice of its own) */
  cloudNoticeStatus: CloudNoticeStatus;
  /** the current notice's (or the digest's) msgId in "Cloud của tôi"; an "ok" quoting it sends this draft */
  cloudMsgId: string | null;
  /** unused (always null): quotes are matched through the stored Cloud message, which carries the cliMsgId */
  cloudCliMsgId: string | null;
  /** when the notice (or digest) went out */
  cloudNoticeAt: number | null;
  /** the newest messages.id of its conversation when its current notice was written: "ok" sends nothing past it */
  cloudNoticeSeenMessageId: number | null;
  /** the owner's "ok" in "Cloud của tôi" that sent it */
  cloudReplyMsgId: string | null;
  /** unused (always null): the grace period was dropped before release */
  sendAfter: number | null;
  decidedAt: number | null;
  decidedVia: DraftDecidedVia | null;
  discardReason: DraftDiscardReason | null;
  discardNote: string | null;
  sendAttemptId: number | null;
}

/** Whether the daemon posted the draft's notice to "Cloud của tôi" (ADR-0007 §7.2). */
export type CloudNoticeStatus = "none" | "sent" | "digest" | "failed";

/** A draft with what readers need around it. */
export interface DraftView {
  draft: Draft;
  /** messages from other people that arrived in the conversation after the draft was made */
  newerMessageCount: number;
}

/** Limits of ADR-0007 §7.1. */
export const DRAFT_LIMITS = {
  /** a pending draft expires this long after it was made */
  ttlMs: 24 * 3_600_000,
  maxPendingPerConversation: 3,
  maxCreatedPerHour: 60,
  maxTextLength: 4000,
  /**
   * a draft still `sending` this long after the claim was left by a process that died mid-send (Ctrl+C, crash): it
   * reads as `failed` (the message may have arrived), as the owner must check Zalo before sending it again
   */
  stuckSendingMs: 10 * 60_000,
} as const;

/** No such draft (or not in this instance's database). */
export class DraftNotFoundError extends Error {
  override name = "DraftNotFoundError";
}

/** The draft changed since the caller read it (another tab, the agent, expiry), or it is no longer pending. */
export class DraftConflictError extends Error {
  override name = "DraftConflictError";
}

/** A draft the rules do not allow (limits, a conversation drafts cannot target, a bad quote or mention). */
export class DraftRefusedError extends Error {
  override name = "DraftRefusedError";
}

/** Newer messages arrived after the draft: the owner confirms before it is sent anyway. */
export class DraftStaleError extends Error {
  override name = "DraftStaleError";
  readonly newerMessageCount: number;

  constructor(newerMessageCount: number) {
    super(`Có ${newerMessageCount} tin mới trong hội thoại sau khi nháp được tạo. Đọc lại rồi xác nhận để vẫn gửi.`);
    this.newerMessageCount = newerMessageCount;
  }
}
