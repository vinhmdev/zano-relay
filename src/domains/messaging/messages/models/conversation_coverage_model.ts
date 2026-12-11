import type { MessageSource } from "./message_model.ts";

/** How many messages of one source a conversation has, and the time span they cover. */
export interface SourceCoverage {
  source: MessageSource;
  count: number;
  oldestAt: number;
  newestAt: number;
}

/** What is stored for one conversation, per first-seen source (listen, cloud_history, phone_sync, sent…). */
export interface ConversationCoverage {
  total: number;
  oldestAt: number | null;
  newestAt: number | null;
  bySource: SourceCoverage[];
}
