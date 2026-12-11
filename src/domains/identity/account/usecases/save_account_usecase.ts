import type { Db } from "../../../../core/database/database_adapter.ts";
import { ContactRepository, type Contact } from "../../../directory/contacts/index.ts";
import { AccountRepository } from "../adapters/account_repository.ts";

/** Records the logged-in account; the account is also a 'self' contact (sender of is_self messages). */
export class SaveAccountUseCase {
  private readonly accounts: AccountRepository;
  private readonly contacts: ContactRepository;

  constructor(db: Db, now: () => number = Date.now) {
    this.accounts = new AccountRepository(db, now);
    this.contacts = new ContactRepository(db, now);
  }

  upsertAccount(u: Contact, loggedIn = false): number {
    const id = this.accounts.upsertAccount(u, loggedIn);
    this.contacts.upsertContact(id, { ...u, source: "self", isFriend: false });
    return id;
  }

  accountIdByUid(zaloUid: string): number | null {
    return this.accounts.accountIdByUid(zaloUid);
  }

  /** Ensure an account row exists for a uid when the profile is not fetched yet (e.g. listen only). */
  ensureAccount(zaloUid: string): number {
    const found = this.accounts.accountIdByUid(zaloUid);
    if (found !== null) return found;
    return this.upsertAccount({
      zaloUid, displayName: null, zaloName: null, username: null, phoneNumber: null, avatarUrl: null,
      gender: null, dob: null, sdob: null, statusText: null, globalId: null, isFriend: false, isBlocked: null, source: "self", raw: undefined,
    });
  }
}
