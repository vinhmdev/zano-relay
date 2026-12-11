import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Contact } from "../../../directory/contacts/index.ts";
import type { Account } from "../models/account_model.ts";
import { SqlValueService } from "../../../../core/database/sql_value_service.ts";

const { textOrNull } = SqlValueService;

const json = (v: unknown): string | null => (v === undefined ? null : JSON.stringify(v));

type Row = Record<string, unknown>;

/** Owns `accounts`: the logged-in Zalo account(s). */
export class AccountRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  upsertAccount(u: Contact, loggedIn = false): number {
    const t = this.now();
    const row = this.db.prepare(`
      INSERT INTO accounts (zalo_uid, display_name, zalo_name, username, phone_number, avatar_url, raw_json, last_login_at, created_at, updated_at)
      VALUES (:uid, :display_name, :zalo_name, :username, :phone, :avatar, :raw, :login, :t, :t)
      ON CONFLICT (zalo_uid) DO UPDATE SET
        display_name  = COALESCE(excluded.display_name, accounts.display_name),
        zalo_name     = COALESCE(excluded.zalo_name, accounts.zalo_name),
        username      = COALESCE(excluded.username, accounts.username),
        phone_number  = COALESCE(excluded.phone_number, accounts.phone_number),
        avatar_url    = COALESCE(excluded.avatar_url, accounts.avatar_url),
        raw_json      = COALESCE(excluded.raw_json, accounts.raw_json),
        last_login_at = COALESCE(excluded.last_login_at, accounts.last_login_at),
        updated_at    = excluded.updated_at
      RETURNING id`).get({
      uid: u.zaloUid, display_name: u.displayName, zalo_name: u.zaloName, username: u.username,
      phone: u.phoneNumber, avatar: u.avatarUrl, raw: json(u.raw), login: loggedIn ? t : null, t,
    }) as Row;
    return Number(row.id);
  }

  accountIdByUid(zaloUid: string): number | null {
    const found = this.db.prepare("SELECT id FROM accounts WHERE zalo_uid = ?").get(zaloUid) as Row | undefined;
    return found ? Number(found.id) : null;
  }

  listAccounts(): Account[] {
    const rows = this.db.prepare("SELECT id, zalo_uid, COALESCE(display_name, zalo_name) AS name, last_login_at FROM accounts ORDER BY COALESCE(last_login_at, 0) DESC, id").all() as Row[];
    return rows.map((r) => ({ id: Number(r.id), zaloUid: String(r.zalo_uid), name: textOrNull(r.name), lastLoginAt: r.last_login_at === null ? null : Number(r.last_login_at) }));
  }
}
