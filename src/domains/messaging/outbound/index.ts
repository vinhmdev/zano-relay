/**
 * messaging/outbound: everything this tool writes to Zalo (send, react, recall/thu hồi, mark read),
 * behind the send switch, the allowlist, rate limits, dry run and the audit trail, for agents (origin mcp) and for drafts the
 * owner sends (origin owner_ui, messaging/drafts: past the send switch and the allowlist). Owns tables `send_attempts` and
 * `allowlist_bindings`, and the `send.enabled` key of config.yaml (the send switch, ADR-0010).
 */
export { OutboundToolHandler } from "./interface/outbound_tool_handler.ts";
export { AllowlistHandler } from "./interface/allowlist_handler.ts";
export { SendSettingsHandler } from "./interface/send_settings_handler.ts";
export { SendSettingsHttpHandler } from "./interface/send_settings_http_handler.ts";
export { ListAllowlistBindingsUseCase } from "./usecases/list_allowlist_bindings_usecase.ts";
export { ExecuteOutboundActionUseCase, type OutboundResult } from "./usecases/execute_outbound_action_usecase.ts";
export { CheckTextMessageUseCase } from "./usecases/check_text_message_usecase.ts";

export const OUTBOUND_OWNED_TABLES = ["send_attempts", "allowlist_bindings"] as const;
