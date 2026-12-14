import { MessageRepository } from "../../messages/index.ts";
import { SendAttemptRepository } from "../../outbound/index.ts";
import { DraftRepository } from "../adapters/draft_repository.ts";
import type { CloudReviewDeps } from "../models/cloud_review_deps_model.ts";
import type { Draft } from "../models/draft_model.ts";

/**
 * The owner's own message is only counted once it is this old: a message Zano-relay just sent can reach the archive
 * (the listener's copy) before its send attempt records the msgId.
 */
const SETTLE_MS = 10_000;

/**
 * The owner already answered a conversation himself (ADR-0007 §7.4): a message from the account there, sent after the
 * draft was made, that Zano-relay did not send (its msgId is in no `send_attempts` row, and it is not a stored send).
 * Every pending draft of that conversation older than his message is discarded with reason `owner_replied`
 * (`decided_via` `auto`). Nothing is posted to Cloud; a later reply to the notice gets the "đã xử lý" answer.
 */
export class CloseRepliedDraftsUseCase {
  private readonly deps: Pick<CloudReviewDeps, "db" | "accountId" | "now" | "log">;
  private readonly drafts: DraftRepository;
  private readonly messages: MessageRepository;
  private readonly attempts: SendAttemptRepository;

  constructor(deps: Pick<CloudReviewDeps, "db" | "accountId" | "now" | "log">) {
    this.deps = deps;
    this.drafts = new DraftRepository(deps.db, deps.now);
    this.messages = new MessageRepository(deps.db, deps.now);
    this.attempts = new SendAttemptRepository(deps.db, deps.now);
  }

  /** How many drafts were closed. */
  execute(): number {
    const byConversation = new Map<number, Draft[]>();
    for (const d of this.drafts.listPending(this.deps.accountId)) {
      if (d.conversationId === null) continue;
      byConversation.set(d.conversationId, [...(byConversation.get(d.conversationId) ?? []), d]);
    }
    let closed = 0;
    for (const [conversationId, drafts] of byConversation) {
      const since = Math.min(...drafts.map((d) => d.createdAt));
      const own = this.messages.listOwnMessagesBetween(conversationId, since, this.deps.now() - SETTLE_MS).filter((m) => m.source !== "sent");
      const ours = this.attempts.listOwnResultMsgIds(own.map((m) => m.msgId));
      const ownerSentAt = own.filter((m) => !ours.has(m.msgId)).map((m) => m.sentAt);
      if (ownerSentAt.length === 0) continue;
      const latest = Math.max(...ownerSentAt);
      for (const d of drafts) {
        if (latest <= d.createdAt) continue;
        const isClosed = this.drafts.change(d.id, d.version, ["pending"], {
          status: "discarded", decidedAt: this.deps.now(), decidedVia: "auto", discardReason: "owner_replied",
        });
        if (isClosed) {
          closed++;
          this.deps.log.info(`Nháp ${d.shortCode} (${d.targetLabel}) tự đóng: chủ tài khoản đã tự trả lời trong hội thoại`);
        }
      }
    }
    return closed;
  }
}
