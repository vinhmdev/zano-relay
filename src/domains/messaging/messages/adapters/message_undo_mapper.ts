import { TimeService } from "../../../../core/time/time_service.ts";
import { ValueTextService } from "../../../../core/text/value_text_service.ts";
import type { ZaloUndo } from "../../../../shared/zalo/zalo_client_model.ts";
import type { MessageUndo } from "../models/message_undo_model.ts";

const zid = (v: unknown): string | null => {
  const x = ValueTextService.nonEmptyText(v);
  return x === "0" ? null : x;
};

/** Undo = the sender recalled a message (content.globalMsgId / cliMsgId point at it). */
function fromZaloUndo(u: ZaloUndo): MessageUndo {
  const d = u.data;
  return {
    threadType: u.isGroup ? "group" : "user",
    zaloThreadId: u.threadId,
    actorUid: String(d.uidFrom),
    targetMsgId: String(d.content.globalMsgId),
    targetCliMsgId: zid(d.content.cliMsgId),
    eventMsgId: String(d.msgId),
    occurredAt: TimeService.toInt(d.ts) ?? Date.now(),
    raw: d,
  };
}

export const MessageUndoMapper = { fromZaloUndo } as const;
