import type { Db } from "../../../../core/database/database_adapter.ts";
import { TextMatchService } from "../../../../core/text/text_match_service.ts";
import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import { ConversationRepository } from "../adapters/conversation_repository.ts";
import type { Conversation } from "../models/conversation_model.ts";

export interface ConversationPage {
  conversations: Conversation[];
  /** position after the last row, or null on the last page */
  next: { lastMessageAt: number; id: number } | { offset: number } | null;
}

/**
 * Conversations, newest activity first; with `query`, only names matching it (best matches first). Conversations in
 * `hidden` (hidden from agents, "Ẩn khỏi agent") are left out.
 */
export class ListConversationsUseCase {
  private readonly conversations: ConversationRepository;
  private readonly hidden: ReadonlySet<number>;

  constructor(db: Db, hidden: ReadonlySet<number> = new Set()) {
    this.conversations = new ConversationRepository(db);
    this.hidden = hidden;
  }

  execute(opts: { query?: string | undefined; threadType?: ThreadType | undefined; limit: number; after?: { lastMessageAt: number; id: number } | null; offset?: number }): ConversationPage {
    if (opts.query && opts.query.trim()) {
      const q = opts.query;
      const matches = this.conversations.allConversations(opts.threadType)
        .filter((c) => !this.hidden.has(c.id))
        .map((c) => ({ c, s: TextMatchService.matchScore(q, c.name) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .map((x) => x.c);
      const offset = opts.offset ?? 0;
      const page = matches.slice(offset, offset + opts.limit);
      return { conversations: page, next: offset + opts.limit < matches.length ? { offset: offset + opts.limit } : null };
    }
    // read as many more rows as there are hidden conversations, so a full page is left after taking them out
    const rows = this.conversations.listConversations(opts.limit + 1 + this.hidden.size, opts.after ?? null, opts.threadType)
      .filter((c) => !this.hidden.has(c.id)).slice(0, opts.limit + 1);
    const page = rows.slice(0, opts.limit);
    const last = page.at(-1);
    return { conversations: page, next: rows.length > opts.limit && last ? { lastMessageAt: last.lastMessageAt ?? 0, id: last.id } : null };
  }
}
