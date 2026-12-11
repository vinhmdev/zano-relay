/** messaging/conversations: 1-1 and group threads. Owns table `conversations`. */
export type { Conversation } from "./models/conversation_model.ts";
export { ConversationRepository } from "./adapters/conversation_repository.ts";
export { ResolveConversationUseCase } from "./usecases/resolve_conversation_usecase.ts";
export { ConversationToolHandler, describeConversation } from "./interface/conversation_tool_handler.ts";

export const CONVERSATIONS_OWNED_TABLES = ["conversations"] as const;
