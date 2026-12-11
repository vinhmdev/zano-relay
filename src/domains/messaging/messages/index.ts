/**
 * messaging/messages: chat messages and everything keyed to them.
 * Owns tables `messages`, `message_mentions`, `reactions`, `message_events` and the FTS index `messages_fts`.
 */
export type { Mention, Message, MessageSource } from "./models/message_model.ts";
export type { Reaction } from "./models/reaction_model.ts";
export type { MessageUndo } from "./models/message_undo_model.ts";
export type { MessageTranscriptRow } from "./models/message_transcript_row_model.ts";
export type { StoredMessage } from "./models/stored_message_model.ts";
export type { ConversationCoverage } from "./models/conversation_coverage_model.ts";
export { MessageMapper } from "./adapters/message_mapper.ts";
export { ReactionMapper } from "./adapters/reaction_mapper.ts";
export { MessageUndoMapper } from "./adapters/message_undo_mapper.ts";
export { MessageRepository } from "./adapters/message_repository.ts";
export { ReactionRepository } from "./adapters/reaction_repository.ts";
export { MessageEventRepository } from "./adapters/message_event_repository.ts";
export { GetMessageUseCase } from "./usecases/get_message_usecase.ts";
export { MessageSearchHandler } from "./interface/message_search_handler.ts";
export { MessageToolHandler, describeMessage } from "./interface/message_tool_handler.ts";

export const MESSAGES_OWNED_TABLES = ["messages", "message_mentions", "reactions", "message_events"] as const;
