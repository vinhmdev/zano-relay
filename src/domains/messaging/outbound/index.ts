/**
 * messaging/outbound: everything this tool writes to Zalo (send, react, recall/thu hồi, mark read),
 * behind the send switch, the conversation's send mode (messaging/send_policies), rate limits, dry run and the audit trail,
 * for agents (origin mcp), for drafts the owner sends (origins owner_ui and owner_zalo, messaging/drafts: past the send
 * switch and the agents' mode rules, never past Chặn) and for the daemon's posts to the owner's "Cloud của tôi" (origin
 * system, the only origin allowed there). Owns tables `send_attempts`, `allowlist_bindings` and `cloud_threads` (which
 * 1-1 thread is "Cloud của tôi"), the `send.enabled` key of config.yaml (the send switch, ADR-0010) and the one-time
 * import of `send.allowlist` into send modes.
 */
export { OutboundToolHandler } from "./interface/outbound_tool_handler.ts";
export { AllowlistHandler } from "./interface/allowlist_handler.ts";
export { SendSettingsHandler } from "./interface/send_settings_handler.ts";
export { SendAttemptHttpHandler } from "./interface/send_attempt_http_handler.ts";
export { SendSettingsHttpHandler } from "./interface/send_settings_http_handler.ts";
export { ExecuteOutboundActionUseCase, type OutboundResult } from "./usecases/execute_outbound_action_usecase.ts";
export { CheckTextMessageUseCase } from "./usecases/check_text_message_usecase.ts";
export { ImportAllowlistUseCase } from "./usecases/import_allowlist_usecase.ts";
export { OutboundRefusedError } from "./models/send_attempt_model.ts";
export { SendAttemptRepository } from "./adapters/send_attempt_repository.ts";
export { CloudThreadRepository, type CloudThread } from "./adapters/cloud_thread_repository.ts";

export const OUTBOUND_OWNED_TABLES = ["send_attempts", "allowlist_bindings", "cloud_threads"] as const;
