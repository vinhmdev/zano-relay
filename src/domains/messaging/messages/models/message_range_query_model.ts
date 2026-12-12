import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";

/** Messages of one account sent in [since, until) (epoch ms), across every conversation or one, read page by page. */
export interface MessageRangeQuery {
  /** the instance's account (ADR-0005: one per instance) */
  accountId: number;
  since: number;
  until: number;
  /** one conversation, or null for all of them */
  conversationId: number | null;
  threadType: ThreadType | null;
  /** only messages sent by this Zalo uid, or null for every sender */
  senderZaloUid: string | null;
  /** oldest = chronological (a transcript to summarise), newest = most recent first */
  order: "oldest" | "newest";
  includeUndone: boolean;
  limit: number;
  /** the last row of the previous page */
  after: { sentAt: number; id: number } | null;
  /** conversations hidden from agents ("Ẩn khỏi agent"): their messages are left out */
  hiddenConversationIds?: readonly number[];
}
