import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import type { GroupTrigger, SendMode, SendPolicyChanger } from "./send_policy_model.ts";

/** Where a policy applies: one conversation of one account, by its Zalo thread id (never a local id or a name). */
export interface ConversationPolicyKey {
  accountId: number;
  threadType: ThreadType;
  zaloThreadId: string;
}

/**
 * A conversation's own policy row (`conversation_policies`). `mode` / `groupTrigger` null: the account's default applies;
 * a row may exist only to hide the conversation from agents (`isHiddenFromMcp`, "Ẩn khỏi agent").
 */
export interface ConversationPolicy extends ConversationPolicyKey {
  id: number;
  mode: SendMode | null;
  groupTrigger: GroupTrigger | null;
  isHiddenFromMcp: boolean;
  version: number;
  updatedAt: number;
  updatedBy: SendPolicyChanger;
}

/** What one write changes; a field left out keeps its value, null goes back to the default. */
export interface ConversationPolicyChange {
  mode?: SendMode | null;
  groupTrigger?: GroupTrigger | null;
  isHiddenFromMcp?: boolean;
}
