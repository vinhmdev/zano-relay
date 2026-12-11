import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";

/**
 * The sender recalled ("thu hồi") a message for everyone; Zalo calls this undo. Stored as a
 * `message_events` row with event_type 'undo'.
 */
export interface MessageUndo {
  threadType: ThreadType;
  zaloThreadId: string;
  actorUid: string;
  targetMsgId: string;
  targetCliMsgId: string | null;
  eventMsgId: string;
  occurredAt: number;
  raw: unknown;
}
