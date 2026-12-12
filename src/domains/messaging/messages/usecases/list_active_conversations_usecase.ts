import type { Db } from "../../../../core/database/database_adapter.ts";
import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import { ConversationRepository, type Conversation } from "../../conversations/index.ts";
import { MessageRepository } from "../adapters/message_repository.ts";
import { rangeAccountId } from "./list_messages_in_range_usecase.ts";
import type { ConversationActivity } from "../models/conversation_activity_model.ts";

/**
 * Conversations of the instance's account with at least one message sent in [since, until), most recently active first, each with its conversation
 * (null only if the row vanished meanwhile); reads the database only.
 */
function execute(
  db: Db, since: number, until: number, threadType: ThreadType | null, hidden: ReadonlySet<number> = new Set(),
): Array<{ activity: ConversationActivity; conversation: Conversation | null }> {
  const accountId = rangeAccountId(db, null);
  if (accountId === null) return [];
  const conversations = new ConversationRepository(db);
  return new MessageRepository(db).countMessagesByConversation(accountId, since, until, threadType)
    .filter((activity) => !hidden.has(activity.conversationId))
    .map((activity) => ({ activity, conversation: conversations.getConversation(activity.conversationId) }));
}

export const ListActiveConversationsUseCase = { execute } as const;
