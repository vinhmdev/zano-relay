/**
 * messaging/drafts: text replies an agent sent with send_message into a conversation set to Chỉ nháp (or a needs_answer
 * group without a tag of the owner), saved for the owner to send, edit or discard on the config page, or to send ("ok")
 * or discard ("huỷ") by replying to its notice in Zalo "Cloud của tôi" (ADR-0007 §7, "Send modes, as built", "Cloud
 * review, as built"). Agents only read them (MCP list_drafts); they never send, approve, edit or discard one. Owns table
 * `drafts`, tables `cloud_review_state` and `cloud_notice_posts` (the notices posted, for their cap) and the
 * `cloud_review.enabled` key of config.yaml (the Cloud review switch).
 */
export { DraftToolHandler } from "./interface/draft_tool_handler.ts";
export { DraftHttpHandler } from "./interface/draft_http_handler.ts";
export { CloudReviewHttpHandler } from "./interface/cloud_review_http_handler.ts";
export { CreateDraftUseCase } from "./usecases/create_draft_usecase.ts";
export { DraftRefusedError } from "./models/draft_model.ts";
export { ListDraftsUseCase } from "./usecases/list_drafts_usecase.ts";
export { DiscardBlockedDraftsUseCase } from "./usecases/discard_blocked_drafts_usecase.ts";
export { RunCloudReviewUseCase } from "./usecases/run_cloud_review_usecase.ts";

export const DRAFTS_OWNED_TABLES = ["drafts", "cloud_review_state", "cloud_notice_posts"] as const;
