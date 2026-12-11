/**
 * New messages of one conversation waiting for their debounce window to close, and the conversation's
 * watermark (`notification_batches`). `pendingCount` 0 means no open batch: only the watermark is kept.
 */
export interface NotificationBatch {
  conversationId: number;
  accountId: number;
  /** sent_at of the newest message already notified (0 before the first notification) */
  notifiedThroughAt: number;
  pendingCount: number;
  firstMessageId: number | null;
  lastMessageId: number | null;
  lastSentAt: number | null;
  mentionsSelf: boolean;
  /** local clock when the batch's first / latest message was stored */
  firstSeenAt: number | null;
  lastSeenAt: number | null;
}

/** One new message added to a conversation's batch. */
export interface NotificationBatchEntry {
  conversationId: number;
  accountId: number;
  messageId: number;
  sentAt: number;
  mentionsSelf: boolean;
}
