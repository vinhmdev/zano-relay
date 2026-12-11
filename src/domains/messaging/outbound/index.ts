/**
 * messaging/outbound: everything this tool writes to Zalo (send, react, recall/thu hồi, mark read),
 * behind the allowlist, rate limits, dry run and the audit trail. Owns tables `send_attempts` and
 * `allowlist_bindings`.
 */
export { OutboundToolHandler } from "./interface/outbound_tool_handler.ts";
export { AllowlistHandler } from "./interface/allowlist_handler.ts";
export { ListAllowlistBindingsUseCase } from "./usecases/list_allowlist_bindings_usecase.ts";

export const OUTBOUND_OWNED_TABLES = ["send_attempts", "allowlist_bindings"] as const;
