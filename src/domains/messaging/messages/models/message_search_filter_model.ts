import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";

/** Filters and paging of one full-text search; every filter is optional (null = any). */
export interface MessageSearchFilter {
  offset?: number;
  conversationId?: number | null;
  threadType?: ThreadType | null;
  /** only messages sent by this Zalo uid */
  senderZaloUid?: string | null;
  /** [since, until) in epoch ms */
  since?: number | null;
  until?: number | null;
  /** relevance = best matches first (bm25), newest = most recent first */
  order?: "relevance" | "newest";
  /** conversations hidden from agents ("Ẩn khỏi agent"): their messages are never found */
  hiddenConversationIds?: readonly number[];
}
