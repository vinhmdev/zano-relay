import type { Db } from "../../../../core/database/database_adapter.ts";
import { TextMatchService } from "../../../../core/text/text_match_service.ts";
import { MAX_CANDIDATES, type Resolution } from "../../../../shared/lookup/resolution_model.ts";
import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import { ConversationRepository } from "../adapters/conversation_repository.ts";
import type { Conversation } from "../models/conversation_model.ts";

/**
 * Find a conversation from what a person or agent typed: internal id ("12"), Zalo thread id, or a
 * name (accent- and case-insensitive: "nguyen van a" finds "Nguyễn Văn A"). Several equally good
 * name matches are returned as candidates, never guessed. A conversation in `hidden` (hidden from agents,
 * "Ẩn khỏi agent") is never found, by any of the three.
 */
export class ResolveConversationUseCase {
  private readonly conversations: ConversationRepository;
  private readonly hidden: ReadonlySet<number>;

  constructor(db: Db, hidden: ReadonlySet<number> = new Set()) {
    this.conversations = new ConversationRepository(db);
    this.hidden = hidden;
  }

  execute(ref: string, threadType?: ThreadType): Resolution<Conversation> {
    const q = ref.trim();
    if (!q) return { status: "not_found" };
    const isVisible = (c: Conversation): boolean => !this.hidden.has(c.id) && (!threadType || c.threadType === threadType);
    if (/^\d{1,11}$/.test(q)) {
      const byId = this.conversations.getConversation(Number(q));
      if (byId && isVisible(byId)) return { status: "found", value: byId };
    }
    const byZalo = this.conversations.conversationsByZaloThreadId(q).filter(isVisible);
    if (byZalo.length === 1 && byZalo[0]) return { status: "found", value: byZalo[0] };
    if (byZalo.length > 1) return { status: "ambiguous", candidates: byZalo.slice(0, MAX_CANDIDATES) };
    return ResolveConversationUseCase.bestByName(q, this.conversations.allConversations(threadType).filter(isVisible));
  }

  /** Highest-scoring names win; a tie at the top is ambiguous. */
  static bestByName(query: string, all: Conversation[]): Resolution<Conversation> {
    const scored = all.map((c) => ({ c, s: TextMatchService.matchScore(query, c.name) })).filter((x) => x.s > 0);
    if (scored.length === 0) return { status: "not_found" };
    const top = Math.max(...scored.map((x) => x.s));
    const best = scored.filter((x) => x.s === top).map((x) => x.c);
    if (best.length === 1 && best[0]) return { status: "found", value: best[0] };
    return { status: "ambiguous", candidates: best.slice(0, MAX_CANDIDATES) };
  }
}
