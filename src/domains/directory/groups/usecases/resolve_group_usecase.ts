import type { Db } from "../../../../core/database/database_adapter.ts";
import { TextMatchService } from "../../../../core/text/text_match_service.ts";
import { MAX_CANDIDATES, type Resolution } from "../../../../shared/lookup/resolution_model.ts";
import { GroupRepository } from "../adapters/group_repository.ts";
import type { StoredContactGroup, StoredGroup } from "../models/stored_group_model.ts";

/** Group by internal id, Zalo group id, or name (accent/case-insensitive); ties come back as candidates. */
export class ResolveGroupUseCase {
  private readonly groups: GroupRepository;

  constructor(db: Db) {
    this.groups = new GroupRepository(db);
  }

  execute(ref: string): Resolution<StoredGroup> {
    const q = ref.trim();
    if (!q) return { status: "not_found" };
    if (/^\d{1,11}$/.test(q)) {
      const byId = this.groups.getGroup(Number(q));
      if (byId) return { status: "found", value: byId };
    }
    const byZalo = this.groups.groupsByZaloId(q);
    if (byZalo.length === 1 && byZalo[0]) return { status: "found", value: byZalo[0] };
    if (byZalo.length > 1) return { status: "ambiguous", candidates: byZalo.slice(0, MAX_CANDIDATES) };
    const scored = this.groups.allGroups().map((g) => ({ g, s: TextMatchService.matchScore(q, g.name) })).filter((x) => x.s > 0);
    if (scored.length === 0) return { status: "not_found" };
    const top = Math.max(...scored.map((x) => x.s));
    const best = scored.filter((x) => x.s === top).map((x) => x.g);
    if (best.length === 1 && best[0]) return { status: "found", value: best[0] };
    return { status: "ambiguous", candidates: best.slice(0, MAX_CANDIDATES) };
  }

  members(groupId: number, opts: { activeOnly: boolean; limit: number; offset: number }) {
    return this.groups.listMembers(groupId, opts);
  }

  /** The groups a contact is an active member of (at most `limit`), and how many there are in all. */
  /** A contact's groups (up to `limit`) and how many there are, leaving out the groups in `hidden` (Zalo group ids hidden from agents). */
  groupsOfContact(contactId: number, limit: number, hidden: ReadonlySet<string> = new Set()): { groups: StoredContactGroup[]; total: number } {
    const total = this.groups.countGroupsOfContact(contactId);
    if (hidden.size === 0) return { groups: this.groups.listGroupsOfContact(contactId, limit), total };
    const visible = this.groups.listGroupsOfContact(contactId, total).filter((g) => !hidden.has(g.group.zaloGroupId));
    return { groups: visible.slice(0, limit), total: visible.length };
  }

  /** Groups, member-of first; with `query`, matching names only, best first; the groups in `hidden` (Zalo group ids) left out before paging. */
  list(opts: { query?: string | undefined; limit: number; offset: number; hidden?: ReadonlySet<string> }): { groups: StoredGroup[]; nextOffset: number | null } {
    let all = this.groups.allGroups();
    const hidden = opts.hidden;
    if (hidden && hidden.size > 0) all = all.filter((g) => !hidden.has(g.zaloGroupId));
    if (opts.query && opts.query.trim()) {
      const q = opts.query;
      all = all.map((g) => ({ g, s: TextMatchService.matchScore(q, g.name) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.g);
    }
    return { groups: all.slice(opts.offset, opts.offset + opts.limit), nextOffset: opts.offset + opts.limit < all.length ? opts.offset + opts.limit : null };
  }
}
