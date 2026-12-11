import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import type { Conversation } from "../../conversations/index.ts";
import type { StoredMessage } from "../../messages/index.ts";
import { CheckTextMessageUseCase } from "../../outbound/index.ts";
import { DraftRepository } from "../adapters/draft_repository.ts";
import { DRAFT_LIMITS, DraftRefusedError, type Draft } from "../models/draft_model.ts";
import { DraftRuleService } from "../services/draft_rule_service.ts";

const HOUR_MS = 3_600_000;

export interface CreateDraftInput {
  conversation: Conversation;
  text: string;
  /** member names or Zalo uids, each written as "@<entry>" in the text (groups only) */
  mentions: string[];
  quote: StoredMessage | null;
  /** the incoming message the draft answers */
  inResponseTo: StoredMessage | null;
  reason: string | null;
  /** the MCP client's name, when it gave one */
  clientLabel: string | null;
}

/**
 * An agent proposes a text reply (MCP `create_draft`, ADR-0007 §7.1). Nothing reaches Zalo: the draft waits for the
 * owner, who sends, edits or discards it on the config page. Allowed whatever the send switch says (a draft is how an
 * agent helps where it may not send). Per-conversation modes (ADR-0007 §6, not built yet) plug in here: a `blocked`
 * conversation will refuse drafts in `targetRefusal`.
 */
export class CreateDraftUseCase {
  private readonly db: Db;
  private readonly drafts: DraftRepository;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly textCheck: CheckTextMessageUseCase;

  constructor(db: Db, now: () => number = Date.now, random: () => number = Math.random) {
    this.db = db;
    this.now = now;
    this.random = random;
    this.drafts = new DraftRepository(db, now);
    this.textCheck = new CheckTextMessageUseCase(db, now);
  }

  execute(input: CreateDraftInput): Draft {
    const conv = input.conversation;
    const refusal = this.targetRefusal(conv) ?? this.contentRefusal(input);
    if (refusal !== null) throw new DraftRefusedError(refusal);
    return DatabaseAdapter.transaction(this.db, () => {
      this.drafts.closeDue();
      if (this.drafts.countPendingInThread(conv.accountId, conv.threadType, conv.zaloThreadId) >= DRAFT_LIMITS.maxPendingPerConversation) {
        throw new DraftRefusedError(`hội thoại "${conv.name}" đã có ${DRAFT_LIMITS.maxPendingPerConversation} nháp đang chờ chủ tài khoản duyệt; `
          + "sửa (edit_draft) hoặc bỏ (discard_draft) một nháp trước khi tạo thêm");
      }
      if (this.drafts.countCreatedSince(conv.accountId, this.now() - HOUR_MS) >= DRAFT_LIMITS.maxCreatedPerHour) {
        throw new DraftRefusedError(`đã tạo ${DRAFT_LIMITS.maxCreatedPerHour} nháp trong một giờ qua (giới hạn); thử lại sau`);
      }
      return this.drafts.insert({
        accountId: conv.accountId, conversationId: conv.id, threadType: conv.threadType, zaloThreadId: conv.zaloThreadId, targetLabel: conv.name,
        text: input.text, mentions: input.mentions, quoteMessageId: input.quote?.id ?? null, inResponseToMessageId: input.inResponseTo?.id ?? null,
        reason: input.reason, clientLabel: input.clientLabel, expiresAt: this.now() + DRAFT_LIMITS.ttlMs,
        shortCode: DraftRuleService.shortCode(this.drafts.openShortCodes(conv.accountId), this.random),
      });
    });
  }

  /** Conversations a draft can never target. */
  private targetRefusal(conv: Conversation): string | null {
    const account = ListAccountsUseCase.execute(this.db).find((a) => a.id === conv.accountId);
    if (!account) return "hội thoại không thuộc tài khoản Zalo nào đã đăng nhập";
    // the owner's own "Cloud của tôi" is the approval channel (ADR-0007 §6 step 3), never a target for agents
    if (conv.threadType === "user" && conv.zaloThreadId === account.zaloUid) return "không tạo nháp vào \"Cloud của tôi\" của chủ tài khoản";
    return null;
  }

  private contentRefusal(input: CreateDraftInput): string | null {
    const conv = input.conversation;
    if (input.text.trim() === "") return "text trống";
    if (input.text.length > DRAFT_LIMITS.maxTextLength) return `text dài quá ${DRAFT_LIMITS.maxTextLength} ký tự`;
    if (input.mentions.length > 0 && conv.threadType !== "group") return "chỉ nhắc tên (mention) được trong nhóm";
    // the send's own mention and quote rules, so the owner is never handed a draft Zalo would refuse
    const sendRefusal = this.textCheck.refusal(conv, input.text, input.mentions, input.quote);
    if (sendRefusal !== null) return sendRefusal;
    if (input.inResponseTo) {
      if (input.inResponseTo.conversationId !== conv.id) return "in_response_to thuộc hội thoại khác";
      if (input.inResponseTo.isSelf) return "in_response_to phải là tin nhắn người khác gửi đến";
    }
    return null;
  }
}
