import type { Db } from "../../../../core/database/database_adapter.ts";
import { MessageRepository } from "../adapters/message_repository.ts";
import type { StoredMessage } from "../models/stored_message_model.ts";

export interface MessagePage {
  /** oldest → newest, ready to read as a transcript */
  messages: StoredMessage[];
  /** where the next (older) page starts, or null when there is nothing older */
  older: { sentAt: number; id: number } | null;
}

/** One page of a conversation, walking backwards from the newest message (or from `before`). */
export class ListMessagesUseCase {
  private readonly messages: MessageRepository;

  constructor(db: Db) {
    this.messages = new MessageRepository(db);
  }

  execute(conversationId: number, opts: { limit: number; before?: { sentAt: number; id: number } | null; since?: number | null; until?: number | null; includeUndone?: boolean }): MessagePage {
    const rows = this.messages.listMessagePage(conversationId, { ...opts, limit: opts.limit + 1 });
    const page = rows.slice(0, opts.limit);
    const oldest = page.at(-1);
    return { messages: page.reverse(), older: rows.length > opts.limit && oldest ? { sentAt: oldest.sentAt, id: oldest.id } : null };
  }
}
