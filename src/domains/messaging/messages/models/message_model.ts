import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import type { Attachment } from "../../../media/attachments/index.ts";

/**
 * Where a message payload came from (messages.source / content_source).
 * `sent` = written by this tool right after a successful send (messaging/outbound); the listener
 * or cloud echo of the same msgId outranks it and merges into the same row.
 */
export type MessageSource = "listen" | "old_messages" | "cloud_history" | "phone_sync" | "sent";

export type MessageKind =
  | "text" | "photo" | "sticker" | "file" | "video" | "voice" | "gif"
  | "link" | "location" | "contact" | "poll" | "todo" | "other";

/** An @mention inside a group message. Stored in `message_mentions`. */
export interface Mention {
  uid: string;
  pos: number;
  len: number;
  type: number | null;
}

/** The message a reply quotes. */
export interface Quote {
  msgId: string | null;
  cliMsgId: string | null;
  senderUid: string | null;
  text: string | null;
}

/** A chat message as mapped from a Zalo payload (no DB ids). Stored in `messages`. */
export interface Message {
  threadType: ThreadType;
  zaloThreadId: string;
  senderUid: string | null;
  senderName: string | null;
  msgId: string;
  cliMsgId: string | null;
  msgType: string;
  kind: MessageKind;
  contentText: string | null;
  contentJson: string | null;
  quote: Quote | null;
  sentAt: number;
  isSelf: boolean;
  ttl: number | null;
  source: MessageSource;
  attachments: Attachment[];
  mentions: Mention[];
  raw: unknown;
}
