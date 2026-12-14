/**
 * messaging/drafts: text replies an agent sent with send_message into a conversation set to Chỉ nháp (or a needs_answer
 * group without a tag of the owner), saved for the owner to send, edit or discard (ADR-0007 §7, "Send modes, as built").
 * Agents only read them (MCP list_drafts); they never send, approve, edit or discard one. Owns table `drafts`.
 */
export { DraftToolHandler } from "./interface/draft_tool_handler.ts";
export { DraftHttpHandler } from "./interface/draft_http_handler.ts";
export { CreateDraftUseCase } from "./usecases/create_draft_usecase.ts";
export { DraftRefusedError } from "./models/draft_model.ts";
export { ListDraftsUseCase } from "./usecases/list_drafts_usecase.ts";
export { DiscardBlockedDraftsUseCase } from "./usecases/discard_blocked_drafts_usecase.ts";

export const DRAFTS_OWNED_TABLES = ["drafts"] as const;
