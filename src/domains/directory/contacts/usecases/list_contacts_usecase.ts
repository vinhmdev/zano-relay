import type { Db } from "../../../../core/database/database_adapter.ts";
import { TextMatchService } from "../../../../core/text/text_match_service.ts";
import { ContactRepository } from "../adapters/contact_repository.ts";
import type { StoredContact } from "../models/stored_contact_model.ts";

/**
 * Contacts, friends first; with `query`, only those whose display name, Zalo name or username matches it, best first.
 * Offset-paginated. Contacts whose Zalo uid is in `hiddenUids` are left out.
 */
export class ListContactsUseCase {
  private readonly contacts: ContactRepository;
  private readonly hiddenUids: ReadonlySet<string>;

  constructor(db: Db, hiddenUids: ReadonlySet<string> = new Set()) {
    this.contacts = new ContactRepository(db);
    this.hiddenUids = hiddenUids;
  }

  execute(opts: { query?: string | undefined; friendsOnly: boolean; limit: number; offset: number }): { contacts: StoredContact[]; nextOffset: number | null } {
    let all = this.contacts.allContacts(opts.friendsOnly).filter((c) => !this.hiddenUids.has(c.zaloUid));
    if (opts.query && opts.query.trim()) {
      const q = opts.query;
      all = all.map((c) => ({ c, s: Math.max(TextMatchService.matchScore(q, c.name), TextMatchService.matchScore(q, c.zaloName), TextMatchService.matchScore(q, c.username)) }))
        .filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.c);
    }
    const page = all.slice(opts.offset, opts.offset + opts.limit);
    return { contacts: page, nextOffset: opts.offset + opts.limit < all.length ? opts.offset + opts.limit : null };
  }
}
