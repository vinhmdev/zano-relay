import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import type { Conversation } from "../../conversations/index.ts";
import type { StoredMessage } from "../../messages/index.ts";
import { CheckTextMessageUseCase, CloudThreadRepository, OutboundRefusedError } from "../../outbound/index.ts";
import { GetSendPolicyUseCase, SendPolicyRuleService, type AgentWriteContext } from "../../send_policies/index.ts";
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
  /** the MCP client's name, when it gave one */
  clientLabel: string | null;
}

/**
 * Saves an agent's send_message as a draft (ADR-0007 §7.1, "Send modes, as built"): the conversation is Chỉ nháp, or a
 * needs_answer group and the message answered does not tag the owner. Nothing reaches Zalo: the draft waits for the
 * owner, who sends, edits or discards it. Allowed whatever the send switch says (the owner approves each draft); refused
 * in Chặn. In a group it must answer an incoming message of the last 24 h (`in_response_to`), and a `mention_only` group
 * only one that tags the owner (ADR-0007 §6). Composed in bootstrap, because outbound, which decides, must not import drafts.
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
    const anchor = this.anchorOf(input);
    return DatabaseAdapter.transaction(this.db, () => {
      // read inside the write transaction, so a Chặn committed meanwhile (which discards waiting drafts) is seen here
      const policy = new GetSendPolicyUseCase(this.db).execute({ accountId: conv.accountId, threadType: conv.threadType, zaloThreadId: conv.zaloThreadId });
      const decision = SendPolicyRuleService.agentWriteDecision(policy, { action: "send_message", threadType: conv.threadType, conversationId: conv.id, conversationName: conv.name, anchor });
      if (decision.kind === "refuse") throw new DraftRefusedError(decision.reason);
      this.drafts.closeDue();
      if (this.drafts.countPendingInThread(conv.accountId, conv.threadType, conv.zaloThreadId) >= DRAFT_LIMITS.maxPendingPerConversation) {
        throw new DraftRefusedError(`hội thoại "${conv.name}" đã có ${DRAFT_LIMITS.maxPendingPerConversation} nháp đang chờ chủ tài khoản duyệt; `
          + "chờ chủ tài khoản gửi hoặc bỏ bớt rồi mới gửi thêm (xem list_drafts)");
      }
      if (this.drafts.countCreatedSince(conv.accountId, this.now() - HOUR_MS) >= DRAFT_LIMITS.maxCreatedPerHour) {
        throw new DraftRefusedError(`đã tạo ${DRAFT_LIMITS.maxCreatedPerHour} nháp trong một giờ qua (giới hạn); thử lại sau`);
      }
      return this.drafts.insert({
        accountId: conv.accountId, conversationId: conv.id, threadType: conv.threadType, zaloThreadId: conv.zaloThreadId, targetLabel: conv.name,
        text: input.text, mentions: input.mentions, quoteMessageId: input.quote?.id ?? null, inResponseToMessageId: input.inResponseTo?.id ?? null,
        reason: null, clientLabel: input.clientLabel, expiresAt: this.now() + DRAFT_LIMITS.ttlMs,
        shortCode: DraftRuleService.shortCode(this.drafts.openShortCodes(conv.accountId), this.random),
        triggerKind: SendPolicyRuleService.draftTriggerKind(conv.threadType, anchor),
      });
    });
  }

  /** The incoming message the draft answers, checked like a send's (another person's, same conversation, 24 h in a group). */
  private anchorOf(input: CreateDraftInput): AgentWriteContext["anchor"] {
    if (!input.inResponseTo) return null;
    const ownerUid = ListAccountsUseCase.execute(this.db).find((a) => a.id === input.conversation.accountId)?.zaloUid ?? null;
    try {
      return this.textCheck.anchor(input.conversation, input.inResponseTo, ownerUid);
    } catch (err) {
      if (err instanceof OutboundRefusedError) throw new DraftRefusedError(err.message);
      throw err;
    }
  }

  /** Conversations a draft can never target. */
  private targetRefusal(conv: Conversation): string | null {
    const account = ListAccountsUseCase.execute(this.db).find((a) => a.id === conv.accountId);
    if (!account) return "hội thoại không thuộc tài khoản Zalo nào đã đăng nhập";
    // the owner's own "Cloud của tôi" is the approval channel (ADR-0007 §6 step 3), never a target for agents
    const cloud = new CloudThreadRepository(this.db).get(conv.accountId);
    const isCloud = conv.threadType === "user" && (conv.zaloThreadId === account.zaloUid || conv.zaloThreadId === cloud?.zaloThreadId);
    if (isCloud) return "không tạo nháp vào \"Cloud của tôi\" của chủ tài khoản";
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
    return null;
  }
}
