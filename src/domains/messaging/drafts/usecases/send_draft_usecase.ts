import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { ConversationRepository, type Conversation } from "../../conversations/index.ts";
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
 * agents' gates (the send switch, the mode's agent rules) do not apply, while Chặn, dry run, rate limits, the account
 * check and pacing do (ExecuteOutboundActionUseCase). An "ok" in "Cloud của tôi" sends the same way, origin `owner_zalo`
 * (`executeFromCloud`). The draft is claimed first (pending → sending, by version, in one transaction), so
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
      // an edited text is not what its Cloud notice shows: forget the notice, so a refused or dry-run send that puts the
      // draft back to pending gets a new notice, and an "ok" to the old one sends nothing
      const forgetsNotice = input.text !== draft.text
        ? { cloudNoticeStatus: "none" as const, cloudMsgId: null, cloudCliMsgId: null, cloudNoticeAt: null, cloudNoticeSeenMessageId: null }
        : {};
      const isClaimed = this.drafts.change(draft.id, draft.version, ["pending"], {
        status: "sending", text: input.text, decidedAt: this.now(), decidedVia: "owner_ui", ...forgetsNotice,
      });
      if (!isClaimed) throw DraftRuleService.conflictError(draft, input.version);
      return { draft, conversation, version: draft.version + 1 };
    });

    return this.deliver(claimed, input.text, "owner_ui");
  }

  /**
   * The owner answered the draft's current notice in "Cloud của tôi" with "ok" (ADR-0007 §7.3, "Cloud review, as
   * built"): claim it (pending → sending, by the version the notice showed) and send its text as origin `owner_zalo`.
   * The caller has checked that the notice shows this version and that nothing new came in since. Refused or dry run →
   * back to pending; a Zalo error → `failed`.
   */
  async executeFromCloud(id: number, version: number, replyMsgId: string): Promise<SendDraftResult> {
    const claimed = DatabaseAdapter.transaction(this.db, () => {
      const draft = this.drafts.get(id);
      if (!draft) throw new DraftNotFoundError(`Không có nháp ${id}`);
      if (draft.status !== "pending" || draft.version !== version) throw DraftRuleService.conflictError(draft, version);
      const conversation = draft.conversationId === null ? null : this.conversations.getConversation(draft.conversationId);
      if (!conversation) throw new DraftRefusedError("hội thoại của nháp không còn trong kho lưu trữ");
      const isClaimed = this.drafts.change(draft.id, draft.version, ["pending"], {
        status: "sending", decidedAt: this.now(), decidedVia: "owner_zalo", cloudReplyMsgId: replyMsgId,
      });
      if (!isClaimed) throw DraftRuleService.conflictError(draft, version);
      return { draft, conversation, version: draft.version + 1 };
    });
    return this.deliver(claimed, claimed.draft.text, "owner_zalo");
  }

  private async deliver(claimed: { draft: Draft; conversation: Conversation; version: number }, text: string, origin: "owner_ui" | "owner_zalo"): Promise<SendDraftResult> {
    const { draft, conversation, version } = claimed;
    const quote = draft.quoteMessageId === null ? null : this.messages.getStoredMessage(draft.quoteMessageId);
    let result: OutboundResult;
    try {
      result = await this.outbound.execute({
        action: "send_message", conversation, text, mentions: this.textCheck.mentionsInText(text, draft.mentions), quote, dryRun: false,
      }, { origin, draftId: draft.id });
    } catch (err) {
      this.drafts.change(draft.id, version, ["sending"], { status: "failed" });
      throw err;
    }
    const attemptId = result.attemptId;
    if (result.status === "sent") this.drafts.change(draft.id, version, ["sending"], { status: "sent", sendAttemptId: attemptId });
    else if (result.status === "failed") this.drafts.change(draft.id, version, ["sending"], { status: "failed", sendAttemptId: attemptId });
    else this.drafts.change(draft.id, version, ["sending"], { status: "pending", decidedAt: null, decidedVia: null, cloudReplyMsgId: null, sendAttemptId: attemptId });
    const updated = this.drafts.get(draft.id);
    if (!updated) throw new DraftNotFoundError(`Không có nháp ${draft.id}`);
    return { draft: updated, status: result.status, reason: result.reason ?? null, sendAttemptId: attemptId };
  }
}
