import type { Db } from "../../../../core/database/database_adapter.ts";
import { ConversationRepository } from "../../conversations/index.ts";
import { MessageRepository } from "../../messages/index.ts";
import { CheckTextMessageUseCase } from "../../outbound/index.ts";
import { DraftRepository } from "../adapters/draft_repository.ts";
import { DRAFT_LIMITS, DraftNotFoundError, DraftRefusedError, type Draft } from "../models/draft_model.ts";
import { DraftRuleService } from "../services/draft_rule_service.ts";

/**
 * The agent revises its own pending draft (MCP `edit_draft`): new information arrived. It must send the version it
 * read, so it never overwrites a draft the owner is acting on. Both the text and the agent's version (original_text)
 * change; mentions whose "@<entry>" left the text are dropped.
 */
export class EditDraftUseCase {
  private readonly drafts: DraftRepository;
  private readonly conversations: ConversationRepository;
  private readonly messages: MessageRepository;
  private readonly textCheck: CheckTextMessageUseCase;

  constructor(db: Db, now: () => number = Date.now) {
    this.drafts = new DraftRepository(db, now);
    this.conversations = new ConversationRepository(db, now);
    this.messages = new MessageRepository(db, now);
    this.textCheck = new CheckTextMessageUseCase(db, now);
  }

  execute(id: number, version: number, text: string): Draft {
    if (text.trim() === "") throw new DraftRefusedError("text trống");
    if (text.length > DRAFT_LIMITS.maxTextLength) throw new DraftRefusedError(`text dài quá ${DRAFT_LIMITS.maxTextLength} ký tự`);
    const current = this.drafts.get(id);
    if (!current) throw new DraftNotFoundError(`không có nháp ${id}`);
    const mentions = this.textCheck.mentionsInText(text, current.mentions);
    const conversation = current.conversationId === null ? null : this.conversations.getConversation(current.conversationId);
    if (conversation) {
      const quote = current.quoteMessageId === null ? null : this.messages.getStoredMessage(current.quoteMessageId);
      const refusal = this.textCheck.refusal(conversation, text, mentions, quote);
      if (refusal !== null) throw new DraftRefusedError(refusal);
    }
    if (!this.drafts.change(id, version, ["pending"], { text, originalText: text, mentions })) throw DraftRuleService.conflictError(current, version);
    const updated = this.drafts.get(id);
    if (!updated) throw new DraftNotFoundError(`không có nháp ${id}`);
    return updated;
  }
}
