import type { Db } from "../../../../core/database/database_adapter.ts";
import { ConversationPolicyRepository } from "../adapters/conversation_policy_repository.ts";
import type { ConversationPolicyKey } from "../models/conversation_policy_model.ts";

/** The conversations the owner hid from agents ("Ẩn khỏi agent"), of every account; read on every MCP read call. */
export const ListHiddenConversationsUseCase = {
  execute: (db: Db): ConversationPolicyKey[] => new ConversationPolicyRepository(db).listHidden()
    .map((r) => ({ accountId: r.accountId, threadType: r.threadType, zaloThreadId: r.zaloThreadId })),
} as const;
