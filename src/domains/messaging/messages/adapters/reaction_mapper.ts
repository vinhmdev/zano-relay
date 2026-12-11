import { TimeService } from "../../../../core/time/time_service.ts";
import { ValueTextService } from "../../../../core/text/value_text_service.ts";
import type { ZaloReaction } from "../../../../shared/zalo/zalo_client_model.ts";
import type { Reaction } from "../models/reaction_model.ts";

const zid = (v: unknown): string | null => {
  const x = ValueTextService.nonEmptyText(v);
  return x === "0" ? null : x;
};

/** One Zalo reaction event may target several messages (content.rMsg[]) → one reaction per target. */
function fromZaloReaction(r: ZaloReaction): Reaction[] {
  const d = r.data;
  const targets = d.content?.rMsg ?? [];
  return targets
    .filter((t) => zid(t.gMsgID))
    .map((t) => ({
      threadType: r.isGroup ? "group" : "user",
      zaloThreadId: r.threadId,
      reactorUid: String(d.uidFrom),
      reactorName: d.dName ? String(d.dName) : null,
      targetMsgId: String(t.gMsgID),
      targetCliMsgId: zid(t.cMsgID),
      icon: String(d.content.rIcon ?? ""),
      reactionType: TimeService.toInt(d.content.rType),
      eventMsgId: String(d.msgId),
      reactedAt: TimeService.toInt(d.ts) ?? Date.now(),
      isSelf: r.isSelf,
      raw: d,
    }));
}

export const ReactionMapper = { fromZaloReaction } as const;
