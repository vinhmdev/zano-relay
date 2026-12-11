/** Database overview printed by `stats`. */
export interface Stats {
  schemaVersion: number;
  counts: Record<string, number>;
  messagesBySource: Array<Record<string, unknown>>;
  topConversations: Array<Record<string, unknown>>;
  lastRuns: Array<Record<string, unknown>>;
}
