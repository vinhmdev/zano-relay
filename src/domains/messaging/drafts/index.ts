/**
 * messaging/drafts: text replies agents propose (MCP create_draft, list_drafts, edit_draft, discard_draft) and the owner
 * sends, edits or discards on the config page (ADR-0007 §7). Agents never send or approve a draft. Owns table `drafts`.
 */
export { DraftToolHandler } from "./interface/draft_tool_handler.ts";
export { DraftHttpHandler } from "./interface/draft_http_handler.ts";
export { ListDraftsUseCase } from "./usecases/list_drafts_usecase.ts";
export { DiscardBlockedDraftsUseCase } from "./usecases/discard_blocked_drafts_usecase.ts";

export const DRAFTS_OWNED_TABLES = ["drafts"] as const;
