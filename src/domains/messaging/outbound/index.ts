/**
 * messaging/outbound: everything this tool writes to Zalo (send, react, recall/thu hồi, mark read),
 * behind the send switch, the conversation's send mode (messaging/send_policies), rate limits, dry run and the audit trail,
 * for agents (origin mcp) and for drafts the owner sends (origin owner_ui, messaging/drafts: past the send switch and the
 * agents' mode rules, never past Chặn). Owns tables `send_attempts` and `allowlist_bindings`, the `send.enabled` key of
 * config.yaml (the send switch, ADR-0010) and the one-time import of `send.allowlist` into send modes.
 */
export { OutboundToolHandler } from "./interface/outbound_tool_handler.ts";
export { AllowlistHandler } from "./interface/allowlist_handler.ts";
export { SendSettingsHandler } from "./interface/send_settings_handler.ts";
export { SendSettingsHttpHandler } from "./interface/send_settings_http_handler.ts";
export { ExecuteOutboundActionUseCase, type OutboundResult } from "./usecases/execute_outbound_action_usecase.ts";
export { CheckTextMessageUseCase } from "./usecases/check_text_message_usecase.ts";
export { ImportAllowlistUseCase } from "./usecases/import_allowlist_usecase.ts";
export { OutboundRefusedError } from "./models/send_attempt_model.ts";

export const OUTBOUND_OWNED_TABLES = ["send_attempts", "allowlist_bindings"] as const;
