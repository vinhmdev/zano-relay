import type { Db } from "../../../../core/database/database_adapter.ts";
import { TextMatchService } from "../../../../core/text/text_match_service.ts";
import { MAX_CANDIDATES, type Resolution } from "../../../../shared/lookup/resolution_model.ts";
import { ContactRepository } from "../adapters/contact_repository.ts";
import type { StoredContact } from "../models/stored_contact_model.ts";

/**
 * Contact by internal id, Zalo uid, or name (accent/case-insensitive); ties come back as candidates. Contacts whose Zalo
 * uid is in `hiddenUids` are treated as missing.
 */
export class ResolveContactUseCase {
  private readonly contacts: ContactRepository;
  private readonly hiddenUids: ReadonlySet<string>;

  constructor(db: Db, hiddenUids: ReadonlySet<string> = new Set()) {
    this.contacts = new ContactRepository(db);
    this.hiddenUids = hiddenUids;
  }

  execute(ref: string): Resolution<StoredContact> {
    const r = this.resolve(ref);
    if (this.hiddenUids.size === 0) return r;
    const isShown = (c: StoredContact): boolean => !this.hiddenUids.has(c.zaloUid);
    if (r.status === "found") return isShown(r.value) ? r : { status: "not_found" };
    if (r.status === "ambiguous") {
      const left = r.candidates.filter(isShown);
      if (left.length === 0) return { status: "not_found" };
      return left.length === 1 && left[0] ? { status: "found", value: left[0] } : { status: "ambiguous", candidates: left };
    }
    return r;
  }

  private resolve(ref: string): Resolution<StoredContact> {
    const q = ref.trim();
    if (!q) return { status: "not_found" };
    if (/^\d{1,11}$/.test(q)) {
      const byId = this.contacts.getContact(Number(q));
      if (byId) return { status: "found", value: byId };
    }
    const byUid = this.contacts.contactsByZaloUid(q);
    if (byUid.length === 1 && byUid[0]) return { status: "found", value: byUid[0] };
    if (byUid.length > 1) return { status: "ambiguous", candidates: byUid.slice(0, MAX_CANDIDATES) };
    const scored = this.contacts.allContacts()
      .map((c) => ({ c, s: Math.max(TextMatchService.matchScore(q, c.name), TextMatchService.matchScore(q, c.zaloName), TextMatchService.matchScore(q, c.username)) }))
      .filter((x) => x.s > 0);
    if (scored.length === 0) return { status: "not_found" };
    const top = Math.max(...scored.map((x) => x.s));
    const best = scored.filter((x) => x.s === top).map((x) => x.c);
    if (best.length === 1 && best[0]) return { status: "found", value: best[0] };
    return { status: "ambiguous", candidates: best.slice(0, MAX_CANDIDATES) };
  }
}
