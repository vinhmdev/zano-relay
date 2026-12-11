import type { Db } from "../../../../core/database/database_adapter.ts";
import { MessageRepository, type StoredMessage } from "../../messages/index.ts";
import { DraftRepository } from "../adapters/draft_repository.ts";
import type { DraftView } from "../models/draft_model.ts";
import { ListDraftsUseCase } from "./list_drafts_usecase.ts";

/** Messages shown before and after a draft's anchor (the contract's "up to 20 around the anchor"). */
const CONTEXT_BEFORE = 15;
const CONTEXT_AFTER = 5;

/** One draft with the conversation's messages around it, oldest first (the page's Nháp screen, ADR-0007 §7.5). */
export class GetDraftUseCase {
  private readonly drafts: DraftRepository;
  private readonly messages: MessageRepository;
  private readonly list: ListDraftsUseCase;

  constructor(db: Db, now: () => number = Date.now) {
    this.drafts = new DraftRepository(db, now);
    this.messages = new MessageRepository(db, now);
    this.list = new ListDraftsUseCase(db, now);
  }

  execute(id: number): { view: DraftView; contextMessages: StoredMessage[] } | null {
    const draft = this.drafts.get(id);
    if (!draft) return null;
    const conv = draft.conversationId;
    if (conv === null) return { view: this.list.view(draft), contextMessages: [] };
    // the anchor: the message the draft answers, else the moment it was made
    const anchor = draft.inResponseToMessageId === null ? null : this.messages.getStoredMessage(draft.inResponseToMessageId);
    const at = anchor?.sentAt ?? draft.createdAt;
    const before = this.messages.listMessagePage(conv, { limit: CONTEXT_BEFORE, until: at + 1, includeUndone: false });
    // the messages right after the anchor, oldest first (not the conversation's newest)
    const after = this.messages.listMessagesInRange({
      accountId: draft.accountId, conversationId: conv, since: at + 1, until: Number.MAX_SAFE_INTEGER, threadType: null, senderZaloUid: null,
      order: "oldest", includeUndone: false, limit: CONTEXT_AFTER, after: null,
    });
    const contextMessages = [...after, ...before].sort((a, b) => a.sentAt - b.sentAt || a.id - b.id);
    return { view: this.list.view(draft), contextMessages };
  }
}
