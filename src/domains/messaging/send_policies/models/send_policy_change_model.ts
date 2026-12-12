import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import type { SendPolicyChanger } from "./send_policy_model.ts";

/** One permission change, kept for good (`send_policy_changes`): the values before and after, who and when. */
export interface SendPolicyChange {
  id: number;
  accountId: number;
  subject: "send_policy_defaults" | "conversation_policy";
  threadType: ThreadType | null;
  zaloThreadId: string | null;
  targetLabel: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  changedBy: SendPolicyChanger;
  changedAt: number;
}
