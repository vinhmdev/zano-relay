import type { Db } from "../../../../core/database/database_adapter.ts";
import type { StoredContact } from "../models/stored_contact_model.ts";
import type { Contact } from "../models/contact_model.ts";
import { SqlValueService } from "../../../../core/database/sql_value_service.ts";

const { textOrNull } = SqlValueService;

const b = (v: boolean | null): number | null => (v === null ? null : v ? 1 : 0);
const json = (v: unknown): string | null => (v === undefined ? null : JSON.stringify(v));

type Row = Record<string, unknown>;

const SELECT_CONTACT = `SELECT id, zalo_uid, COALESCE(display_name, zalo_name, username, zalo_uid) AS name, zalo_name, username, phone_number,
  is_friend, is_blocked, source, updated_at FROM users`;

const toStoredContact = (r: Row): StoredContact => ({
  id: Number(r.id),
  zaloUid: String(r.zalo_uid),
  name: String(r.name),
  zaloName: textOrNull(r.zalo_name),
  username: textOrNull(r.username),
  phoneNumber: textOrNull(r.phone_number),
  isFriend: Number(r.is_friend) === 1,
  isBlocked: Number(r.is_blocked) === 1,
  source: String(r.source) as StoredContact["source"],
  updatedAt: Number(r.updated_at),
});

/** Owns `users` (canonical noun: contact). All writes are idempotent upserts. */
export class ContactRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  upsertContact(accountId: number, u: Contact): number {
    const t = this.now();
    const row = this.db.prepare(`
      INSERT INTO users (account_id, zalo_uid, display_name, zalo_name, username, phone_number, avatar_url,
                         gender, dob, sdob, status_text, global_id, is_friend, is_blocked, source, raw_json, created_at, updated_at)
      VALUES (:acc, :uid, :display_name, :zalo_name, :username, :phone, :avatar,
              :gender, :dob, :sdob, :status, :global_id, COALESCE(:is_friend, 0), COALESCE(:is_blocked, 0), :source, :raw, :t, :t)
      ON CONFLICT (account_id, zalo_uid) DO UPDATE SET
        display_name = COALESCE(excluded.display_name, users.display_name),
        zalo_name    = COALESCE(excluded.zalo_name, users.zalo_name),
        username     = COALESCE(excluded.username, users.username),
        phone_number = COALESCE(excluded.phone_number, users.phone_number),
        avatar_url   = COALESCE(excluded.avatar_url, users.avatar_url),
        gender       = COALESCE(excluded.gender, users.gender),
        dob          = COALESCE(excluded.dob, users.dob),
        sdob         = COALESCE(excluded.sdob, users.sdob),
        status_text  = COALESCE(excluded.status_text, users.status_text),
        global_id    = COALESCE(excluded.global_id, users.global_id),
        is_friend    = COALESCE(:is_friend, users.is_friend),
        is_blocked   = COALESCE(:is_blocked, users.is_blocked),
        source       = CASE WHEN users.source = 'self' THEN 'self'
                            WHEN excluded.source IN ('self', 'friend') THEN excluded.source
                            WHEN users.source = 'message' THEN excluded.source
                            ELSE users.source END,
        raw_json     = COALESCE(excluded.raw_json, users.raw_json),
        updated_at   = excluded.updated_at
      RETURNING id`).get({
      acc: accountId, uid: u.zaloUid, display_name: u.displayName, zalo_name: u.zaloName, username: u.username,
      phone: u.phoneNumber, avatar: u.avatarUrl, gender: u.gender, dob: u.dob, sdob: u.sdob, status: u.statusText,
      global_id: u.globalId, is_friend: b(u.isFriend), is_blocked: b(u.isBlocked), source: u.source, raw: json(u.raw), t,
    }) as Row;
    return Number(row.id);
  }

  /** Minimal contact seen only as a message sender / reactor; only fills a missing name, never overwrites. */
  ensureContact(accountId: number, zaloUid: string, displayName: string | null): number {
    const t = this.now();
    const row = this.db.prepare(`
      INSERT INTO users (account_id, zalo_uid, display_name, source, created_at, updated_at)
      VALUES (?, ?, ?, 'message', ?, ?)
      ON CONFLICT (account_id, zalo_uid) DO UPDATE SET
        display_name = COALESCE(users.display_name, excluded.display_name),
        updated_at   = CASE WHEN users.display_name IS NULL AND excluded.display_name IS NOT NULL
                            THEN excluded.updated_at ELSE users.updated_at END
      RETURNING id`).get(accountId, zaloUid, displayName, t, t) as Row;
    return Number(row.id);
  }

  setFriend(contactId: number, isFriend: boolean, at: number): void {
    this.db.prepare("UPDATE users SET is_friend = ?, updated_at = ? WHERE id = ?").run(isFriend ? 1 : 0, at, contactId);
  }

  /** Friends not returned by the latest full friend list are no longer friends. */
  markNonFriends(accountId: number, friendUids: string[]): number {
    const t = this.now();
    const res = this.db.prepare(`
      UPDATE users SET is_friend = 0, updated_at = ?
      WHERE account_id = ? AND is_friend = 1 AND zalo_uid NOT IN (SELECT value FROM json_each(?))`).run(t, accountId, JSON.stringify(friendUids));
    return Number(res.changes);
  }

  hasDisplayName(accountId: number, zaloUid: string): boolean {
    const r = this.db.prepare("SELECT display_name FROM users WHERE account_id = ? AND zalo_uid = ?").get(accountId, zaloUid) as Row | undefined;
    return !!r?.display_name;
  }

  contactIdByZaloUid(accountId: number, zaloUid: string): number | null {
    const r = this.db.prepare("SELECT id FROM users WHERE account_id = ? AND zalo_uid = ?").get(accountId, zaloUid) as Row | undefined;
    return r ? Number(r.id) : null;
  }

  getContact(id: number): StoredContact | null {
    const r = this.db.prepare(`${SELECT_CONTACT} WHERE id = ?`).get(id) as Row | undefined;
    return r ? toStoredContact(r) : null;
  }

  contactsByZaloUid(zaloUid: string): StoredContact[] {
    return (this.db.prepare(`${SELECT_CONTACT} WHERE zalo_uid = ? ORDER BY id`).all(zaloUid) as Row[]).map(toStoredContact);
  }

  /** Every contact except the account itself, friends first then by name. */
  allContacts(friendsOnly = false): StoredContact[] {
    return (this.db.prepare(`${SELECT_CONTACT} WHERE source <> 'self' ${friendsOnly ? "AND is_friend = 1" : ""} ORDER BY is_friend DESC, name COLLATE NOCASE, id`)
      .all() as Row[]).map(toStoredContact);
  }
}
