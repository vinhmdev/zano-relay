import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";

/** One reaction on one target message. Stored in `reactions`. */
export interface Reaction {
  threadType: ThreadType;
  zaloThreadId: string;
  reactorUid: string;
  reactorName: string | null;
  targetMsgId: string;
  targetCliMsgId: string | null;
  icon: string;
  reactionType: number | null;
  eventMsgId: string;
  reactedAt: number;
  isSelf: boolean;
  raw: unknown;
}
