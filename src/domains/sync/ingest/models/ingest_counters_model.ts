/** What one ingest session wrote (shown by sync / listen summaries). `undos` = recalled messages. */
export interface IngestCounters {
  messagesInserted: number;
  messagesUpdated: number;
  edits: number;
  reactions: number;
  undos: number;
  events: number;
}

export const emptyIngestCounters = (): IngestCounters => ({ messagesInserted: 0, messagesUpdated: 0, edits: 0, reactions: 0, undos: 0, events: 0 });
