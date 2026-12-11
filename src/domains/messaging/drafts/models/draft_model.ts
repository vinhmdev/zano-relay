import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";

/**
 * pending → sending → sent | failed (the owner sent it), pending → discarded (the owner or the agent), pending →
 * expired (24 h). `approved` is kept for the Cloud channel's grace period (ADR-0007 §7.3, not built yet).
 */
export type DraftStatus = "pending" | "approved" | "sending" | "sent" | "failed" | "discarded" | "expired";

/** Who closed a draft. `owner_zalo` and `auto` belong to the Cloud channel (not built yet). */
export type DraftDecidedVia = "owner_ui" | "owner_zalo" | "mcp" | "auto" | "expiry";

/** Why a draft was discarded. `owner_replied` and `blocked` close drafts by themselves (ADR-0007 §7.4, not built yet). */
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
  cloudNoticeStatus: "none" | "sent" | "digest" | "failed";
  sendAfter: number | null;
  decidedAt: number | null;
  decidedVia: DraftDecidedVia | null;
  discardReason: DraftDiscardReason | null;
  discardNote: string | null;
  sendAttemptId: number | null;
}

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
