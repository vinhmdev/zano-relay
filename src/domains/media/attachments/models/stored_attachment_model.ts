/** An attachment row read back with its message's account, conversation and time. */
export interface StoredAttachment {
  messageId: number;
  ordinal: number;
  accountId: number;
  conversationId: number;
  sentAt: number;
  kind: string;
  url: string | null;
  hdUrl: string | null;
  thumbUrl: string | null;
  fileName: string | null;
  fileExt: string | null;
  fileSize: number | null;
  width: number | null;
  height: number | null;
}
