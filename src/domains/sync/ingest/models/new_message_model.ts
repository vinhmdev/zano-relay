import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import type { MessageSource } from "../../../messaging/messages/index.ts";

/**
 * A message row the ingest inserted for the first time (not an update, an edit or the echo of a
 * message already stored), reported to `IngestHooks.onNewMessages` after COMMIT. Carries ids and
 * times only, never content.
 */
export interface NewMessage {
  accountId: number;
  /** messages.id */
  messageId: number;
  conversationId: number;
  threadType: ThreadType;
  zaloThreadId: string;
  source: MessageSource;
  isSelf: boolean;
  sentAt: number;
  /** Zalo uids @mentioned in the message */
  mentionUids: string[];
}
