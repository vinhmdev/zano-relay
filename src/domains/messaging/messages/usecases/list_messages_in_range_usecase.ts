import type { Db } from "../../../../core/database/database_adapter.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import { ConversationRepository, type Conversation } from "../../conversations/index.ts";
import { MessageRepository } from "../adapters/message_repository.ts";
import type { MessageRangeQuery } from "../models/message_range_query_model.ts";
import type { StoredMessage } from "../models/stored_message_model.ts";

export interface MessageRangePage {
  /** in the requested order */
  messages: StoredMessage[];
  /** where the next page starts, or null on the last page */
  next: { sentAt: number; id: number } | null;
  /** the conversation of every message on the page, by conversation_id */
  conversations: Map<number, Conversation>;
}

/**
 * The account a range read covers: the conversation's when one is named, else the most recently logged-in account
 * (ADR-0005: an instance's database holds one account). null when the database has no account yet.
 */
export function rangeAccountId(db: Db, conversation: Conversation | null): number | null {
  return conversation ? conversation.accountId : ListAccountsUseCase.execute(db)[0]?.id ?? null;
}

/** One page of the messages sent in a time range, across every conversation or one; reads the database only. */
export class ListMessagesInRangeUseCase {
  private readonly messages: MessageRepository;
  private readonly conversations: ConversationRepository;
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
    this.messages = new MessageRepository(db);
    this.conversations = new ConversationRepository(db);
  }

  execute(query: Omit<MessageRangeQuery, "accountId">): MessageRangePage {
    const conversation = query.conversationId === null ? null : this.conversations.getConversation(query.conversationId);
    const accountId = rangeAccountId(this.db, conversation);
    if (accountId === null) return { messages: [], next: null, conversations: new Map() };
    const rows = this.messages.listMessagesInRange({ ...query, accountId, limit: query.limit + 1 });
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const conversations = new Map<number, Conversation>();
    for (const id of new Set(page.map((m) => m.conversationId))) {
      const c = this.conversations.getConversation(id);
      if (c) conversations.set(id, c);
    }
    return { messages: page, next: rows.length > query.limit && last ? { sentAt: last.sentAt, id: last.id } : null, conversations };
  }
}
