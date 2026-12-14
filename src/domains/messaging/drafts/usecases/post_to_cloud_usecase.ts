import type { Conversation } from "../../conversations/index.ts";
import { ConversationRepository } from "../../conversations/index.ts";
import { CloudThreadRepository, type OutboundResult } from "../../outbound/index.ts";
import { IngestPayloadUseCase } from "../../../sync/ingest/index.ts";
import type { CloudReviewDeps } from "../models/cloud_review_deps_model.ts";

/**
 * Post a text to the owner's "Cloud của tôi" as origin `system`: draft notices and Zano-relay's answers (ADR-0007
 * §7.2). "Cloud của tôi" is the 1-1 thread the owner linked (`cloud_threads`, LinkCloudThreadUseCase), not the
 * account's own uid. It goes through the one write pipeline (audit, account check, pacing), which lets `system` write
 * there and nowhere else, and keeps it out of the rate limits.
 */
export class PostToCloudUseCase {
  private readonly deps: CloudReviewDeps;

  constructor(deps: CloudReviewDeps) {
    this.deps = deps;
  }

  /** The linked Cloud conversation, or null while the owner has not linked one. */
  cloudConversation(): Conversation | null {
    const cloud = new CloudThreadRepository(this.deps.db).get(this.deps.accountId);
    if (!cloud) return null;
    const id = new IngestPayloadUseCase(this.deps.db, this.deps.accountId, this.deps.now).conversationFor("user", cloud.zaloThreadId);
    return new ConversationRepository(this.deps.db, this.deps.now).getConversation(id);
  }

  async execute(text: string, draftId: number | null): Promise<OutboundResult> {
    const conversation = this.cloudConversation();
    if (!conversation) throw new Error("chưa nối \"Cloud của tôi\": chủ tài khoản chưa gõ mã nối ở đó");
    const result = await this.deps.outbound.execute(
      { action: "send_message", conversation, text, mentions: [], quote: null, dryRun: false },
      { origin: "system", draftId },
    );
    if (result.status !== "sent") this.deps.log.warn(`Không gửi được tin vào "Cloud của tôi" (${result.status}): ${result.reason ?? ""}`);
    return result;
  }
}
