import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { ConversationRepository } from "../../conversations/index.ts";
import { MessageRepository } from "../../messages/index.ts";
import { CheckTextMessageUseCase, type ExecuteOutboundActionUseCase, type OutboundResult } from "../../outbound/index.ts";
import { DraftRepository } from "../adapters/draft_repository.ts";
import { DRAFT_LIMITS, DraftNotFoundError, DraftRefusedError, DraftStaleError, type Draft } from "../models/draft_model.ts";
import { DraftRuleService } from "../services/draft_rule_service.ts";

export interface SendDraftInput {
  id: number;
  /** the version the owner saw */
  version: number;
  /** the final text: the draft's, or the owner's edit of it */
  text: string;
  /** send even though newer messages arrived after the draft */
  confirmStale: boolean;
}

export interface SendDraftResult {
  draft: Draft;
  status: OutboundResult["status"];
  reason: string | null;
  sendAttemptId: number | null;
}

/**
 * The owner sends a draft from the config page (ADR-0007 §7.5), origin `owner_ui`: the owner's click is the approval, so the
 * agents' gates (the send switch, the allowlist) do not apply, while dry run, rate limits, the account check and pacing
 * do (ExecuteOutboundActionUseCase). The draft is claimed first (pending → sending, by version, in one transaction), so
 * two tabs or two clicks send it once. Sent → `sent`; a Zalo error → `failed` (it may have arrived: never retried by
 * itself); refused or dry run → back to `pending` with the owner's text, to send later.
 */
export class SendDraftUseCase {
  private readonly db: Db;
  private readonly now: () => number;
  private readonly outbound: ExecuteOutboundActionUseCase;
  private readonly drafts: DraftRepository;
  private readonly conversations: ConversationRepository;
  private readonly messages: MessageRepository;
  private readonly textCheck: CheckTextMessageUseCase;

  constructor(db: Db, outbound: ExecuteOutboundActionUseCase, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
    this.outbound = outbound;
    this.drafts = new DraftRepository(db, now);
    this.conversations = new ConversationRepository(db, now);
    this.messages = new MessageRepository(db, now);
    this.textCheck = new CheckTextMessageUseCase(db, now);
  }

  async execute(input: SendDraftInput): Promise<SendDraftResult> {
    if (input.text.trim() === "") throw new DraftRefusedError("text trống");
    if (input.text.length > DRAFT_LIMITS.maxTextLength) throw new DraftRefusedError(`text dài quá ${DRAFT_LIMITS.maxTextLength} ký tự`);
    const claimed = DatabaseAdapter.transaction(this.db, () => {
      const draft = this.drafts.get(input.id);
      if (!draft) throw new DraftNotFoundError(`Không có nháp ${input.id}`);
      if (draft.status !== "pending" || draft.version !== input.version) throw DraftRuleService.conflictError(draft, input.version);
      const conversation = draft.conversationId === null ? null : this.conversations.getConversation(draft.conversationId);
      if (!conversation) throw new DraftRefusedError("hội thoại của nháp không còn trong kho lưu trữ");
      const newer = this.messages.countIncomingSince(conversation.id, draft.createdAt);
      if (newer > 0 && !input.confirmStale) throw new DraftStaleError(newer);
      const isClaimed = this.drafts.change(draft.id, draft.version, ["pending"], {
        status: "sending", text: input.text, decidedAt: this.now(), decidedVia: "owner_ui",
      });
      if (!isClaimed) throw DraftRuleService.conflictError(draft, input.version);
      return { draft, conversation, version: draft.version + 1 };
    });

    const { draft, conversation, version } = claimed;
    const quote = draft.quoteMessageId === null ? null : this.messages.getStoredMessage(draft.quoteMessageId);
    let result: OutboundResult;
    try {
      result = await this.outbound.execute({
        action: "send_message", conversation, text: input.text, mentions: this.textCheck.mentionsInText(input.text, draft.mentions), quote, dryRun: false,
      }, { origin: "owner_ui", draftId: draft.id });
    } catch (err) {
      this.drafts.change(draft.id, version, ["sending"], { status: "failed" });
      throw err;
    }
    const attemptId = result.attemptId;
    if (result.status === "sent") this.drafts.change(draft.id, version, ["sending"], { status: "sent", sendAttemptId: attemptId });
    else if (result.status === "failed") this.drafts.change(draft.id, version, ["sending"], { status: "failed", sendAttemptId: attemptId });
    else this.drafts.change(draft.id, version, ["sending"], { status: "pending", decidedAt: null, decidedVia: null, sendAttemptId: attemptId });
    const updated = this.drafts.get(draft.id);
    if (!updated) throw new DraftNotFoundError(`Không có nháp ${draft.id}`);
    return { draft: updated, status: result.status, reason: result.reason ?? null, sendAttemptId: attemptId };
  }
}
