import type { MessageKind, MessageSource } from "./message_model.ts";

/** A message as read back from the database (what tools show), with its attachments and reactions. */
export interface StoredMessage {
  id: number;
  accountId: number;
  conversationId: number;
  msgId: string;
  cliMsgId: string | null;
  senderZaloUid: string | null;
  senderName: string | null;
  isSelf: boolean;
  kind: MessageKind;
  msgType: string;
  contentText: string | null;
  quote: { msgId: string | null; cliMsgId: string | null; text: string | null } | null;
  replyToMessageId: number | null;
  sentAt: number;
  /** when this archive stored the row, by this machine's clock (sentAt is Zalo's) */
  storedAt: number;
  isUndone: boolean;
  undoneAt: number | null;
  source: MessageSource;
  contentSource: MessageSource;
  /** metadata only: whether a download URL is stored, never the file */
  attachments: Array<{ ordinal: number; kind: string; fileName: string | null; fileSize: number | null; hasUrl: boolean }>;
  reactions: Array<{ icon: string; byZaloUid: string; at: number }>;
  /** contacts the message mentions; `isAll` for @All (mentioned uid '-1'); `name` from the stored contact, else null */
  mentions: Array<{ zaloUid: string; name: string | null; pos: number; len: number; isAll: boolean }>;
}
