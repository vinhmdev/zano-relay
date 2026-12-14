/**
 * messaging/send_policies: per-conversation send modes (ADR-0007 §4, §6): Cho phép (`auto_send`), Chỉ nháp (`draft_only`),
 * Chặn (`blocked`); for groups the trigger (`mention_only`, `needs_answer`); the "Ẩn khỏi agent" flag
 * (`is_hidden_from_mcp`); each account's defaults and the history of every change. Keyed by Zalo thread id, never by a
 * local id or a name. Read on every write and ping, so a change reaches running processes at once; only the owner (config
 * page, CLI) changes them, never an MCP tool. Owns tables `send_policy_defaults`, `conversation_policies` and
 * `send_policy_changes`. Imports only messaging/conversations (names for its page), so every other messaging feature may
 * read it.
 */
export { SendPolicyHandler } from "./interface/send_policy_handler.ts";
export { ConversationPolicyHttpHandler } from "./interface/conversation_policy_http_handler.ts";
export { SEND_MODES, GROUP_TRIGGERS, SendPolicyConflictError, SendPolicyInvalidError } from "./models/send_policy_model.ts";
export type { SendMode, GroupTrigger, SendPolicy } from "./models/send_policy_model.ts";
export type { ConversationPolicyKey } from "./models/conversation_policy_model.ts";
export type { SendPolicyDefault } from "./models/send_policy_default_model.ts";
export { SendPolicyRuleService, type AgentWriteContext, type AgentWriteDecision } from "./services/send_policy_rule_service.ts";
export { GetSendPolicyUseCase } from "./usecases/get_send_policy_usecase.ts";
export { GetSendPolicyDefaultUseCase } from "./usecases/get_send_policy_default_usecase.ts";
export { ListHiddenConversationsUseCase } from "./usecases/list_hidden_conversations_usecase.ts";
export { SetSendPolicyDefaultUseCase } from "./usecases/set_send_policy_default_usecase.ts";
export { CreateSendPolicyDefaultUseCase } from "./usecases/create_send_policy_default_usecase.ts";

export const SEND_POLICIES_OWNED_TABLES = ["send_policy_defaults", "conversation_policies", "send_policy_changes"] as const;
