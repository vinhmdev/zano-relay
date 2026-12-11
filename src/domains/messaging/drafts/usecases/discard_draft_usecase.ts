import type { Db } from "../../../../core/database/database_adapter.ts";
import { DraftRepository } from "../adapters/draft_repository.ts";
import { DraftNotFoundError, type Draft } from "../models/draft_model.ts";
import { DraftRuleService } from "../services/draft_rule_service.ts";

/**
 * A pending draft is discarded: by the owner on the page (with the version the page showed), or by the agent that withdraws it
 * (MCP `discard_draft`, any version while it is still pending). Nothing reaches Zalo.
 */
export class DiscardDraftUseCase {
  private readonly drafts: DraftRepository;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.now = now;
    this.drafts = new DraftRepository(db, now);
  }

  execute(id: number, by: { who: "owner" | "agent"; version: number | null; note: string | null }): Draft {
    const current = this.drafts.get(id);
    if (!current) throw new DraftNotFoundError(`không có nháp ${id}`);
    const version = by.version ?? current.version;
    const isChanged = this.drafts.change(id, version, ["pending"], {
      status: "discarded", decidedAt: this.now(), decidedVia: by.who === "owner" ? "owner_ui" : "mcp", discardReason: by.who, discardNote: by.note,
    });
    if (!isChanged) throw DraftRuleService.conflictError(current, version);
    const updated = this.drafts.get(id);
    if (!updated) throw new DraftNotFoundError(`không có nháp ${id}`);
    return updated;
  }
}
