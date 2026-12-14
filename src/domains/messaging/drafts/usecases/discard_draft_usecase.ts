import type { Db } from "../../../../core/database/database_adapter.ts";
import { DraftRepository } from "../adapters/draft_repository.ts";
import { DraftNotFoundError, type Draft } from "../models/draft_model.ts";
import { DraftRuleService } from "../services/draft_rule_service.ts";

/**
 * The owner discards a pending draft: on the page (with the version the page showed; null = whatever version is pending)
 * or with "huỷ" in reply to its notice in "Cloud của tôi" (`via` owner_zalo). Nothing reaches Zalo. Agents cannot
 * discard a draft (no MCP tool since 14/12); `discard_reason` 'agent' stays in the schema only for rows written before that.
 */
export class DiscardDraftUseCase {
  private readonly drafts: DraftRepository;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.now = now;
    this.drafts = new DraftRepository(db, now);
  }

  execute(id: number, by: { who: "owner"; version: number | null; note: string | null; via?: "owner_ui" | "owner_zalo" }): Draft {
    const current = this.drafts.get(id);
    if (!current) throw new DraftNotFoundError(`không có nháp ${id}`);
    const version = by.version ?? current.version;
    const isChanged = this.drafts.change(id, version, ["pending"], {
      status: "discarded", decidedAt: this.now(), decidedVia: by.via ?? "owner_ui", discardReason: by.who, discardNote: by.note,
    });
    if (!isChanged) throw DraftRuleService.conflictError(current, version);
    const updated = this.drafts.get(id);
    if (!updated) throw new DraftNotFoundError(`không có nháp ${id}`);
    return updated;
  }
}
