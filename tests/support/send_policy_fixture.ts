import type { Db } from "../../src/core/database/database_adapter.ts";
import type { Conversation } from "../../src/domains/messaging/conversations/index.ts";
import type { ConversationPolicyChange, ConversationPolicyKey } from "../../src/domains/messaging/send_policies/models/conversation_policy_model.ts";
import { GetSendPolicyUseCase } from "../../src/domains/messaging/send_policies/usecases/get_send_policy_usecase.ts";
import { SetConversationPolicyUseCase } from "../../src/domains/messaging/send_policies/usecases/set_conversation_policy_usecase.ts";
import { conversationOf } from "./draft_fixture.ts";

/**
 * Give a conversation its own mode, group trigger or "Ẩn khỏi agent", as the owner would (CLI): a stored conversation, a
 * Zalo thread id of the seeded archive, or a key (a policy needs no stored conversation).
 */
export function setPolicy(db: Db, target: Conversation | string | ConversationPolicyKey, change: ConversationPolicyChange): void {
  const conv = typeof target === "string" ? conversationOf(db, target) : target;
  const key = { accountId: conv.accountId, threadType: conv.threadType, zaloThreadId: conv.zaloThreadId };
  const version = new GetSendPolicyUseCase(db).rowVersion(key);
  const targetLabel = "name" in conv && typeof conv.name === "string" ? conv.name : conv.zaloThreadId;
  new SetConversationPolicyUseCase(db).execute({ key, targetLabel, change, version, by: "cli" });
}
