import type { Db } from "../../../../core/database/database_adapter.ts";
import { MessageRepository } from "../../messages/index.ts";
import { DraftRepository, type DraftListFilter } from "../adapters/draft_repository.ts";
import type { Draft, DraftView } from "../models/draft_model.ts";
import { DraftRuleService } from "../services/draft_rule_service.ts";

/** `open`: drafts still waiting (oldest first, the page's Nháp screen). `closed`: what became of the rest (newest first). */
export type DraftListView = "open" | "closed";

const CLOSED_STATUSES = ["sent", "failed", "discarded", "expired"] as const;

/**
 * Drafts with the count of newer messages from other people in their conversation (MCP `list_drafts`, the page's Nháp
 * screen). Read-only: an expired pending draft is reported as expired without writing, so it works in `mcp --read-only`.
 */
export class ListDraftsUseCase {
  private readonly drafts: DraftRepository;
  private readonly messages: MessageRepository;

  constructor(db: Db, now: () => number = Date.now) {
    this.drafts = new DraftRepository(db, now);
    this.messages = new MessageRepository(db, now);
  }

  execute(f: {
    view: DraftListView | null; statuses: DraftListFilter["statuses"]; conversationId: number | null; afterId: number | null; limit: number;
    hiddenConversationIds?: readonly number[];
  }): DraftView[] {
    const statuses = f.statuses ?? (f.view === "open" ? DraftRuleService.OPEN_STATUSES : f.view === "closed" ? CLOSED_STATUSES : null);
    const order = f.view === "closed" ? "desc" : "asc";
    return this.drafts.list({ statuses, conversationId: f.conversationId, order, afterId: f.afterId, limit: f.limit, hiddenConversationIds: f.hiddenConversationIds ?? [] })
      .map((d) => this.view(d));
  }

  /** One draft, or null when it does not exist or its conversation is in `hidden` (hidden from agents). */
  get(id: number, hidden: ReadonlySet<number> = new Set()): Draft | null {
    const d = this.drafts.get(id);
    return d && (d.conversationId === null || !hidden.has(d.conversationId)) ? d : null;
  }

  view(draft: Draft): DraftView {
    const newerMessageCount = draft.conversationId === null ? 0 : this.messages.countIncomingSince(draft.conversationId, draft.createdAt);
    return { draft, newerMessageCount };
  }

  /** Pending drafts not yet expired. */
  countPending(): number {
    return this.drafts.countPending();
  }
}
