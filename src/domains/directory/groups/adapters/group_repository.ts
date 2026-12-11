import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Group } from "../models/group_model.ts";
import type { GroupMemberRole } from "../models/group_member_model.ts";
import type { StoredContactGroup, StoredGroup, StoredGroupMember } from "../models/stored_group_model.ts";
import { SqlValueService } from "../../../../core/database/sql_value_service.ts";

const { textOrNull } = SqlValueService;

const json = (v: unknown): string | null => (v === undefined ? null : JSON.stringify(v));

type Row = Record<string, unknown>;

const SELECT_GROUP = "SELECT id, zalo_group_id, COALESCE(name, zalo_group_id) AS name, description, total_member, is_member FROM chat_groups";

const toStoredGroup = (r: Row): StoredGroup => ({
  id: Number(r.id),
  zaloGroupId: String(r.zalo_group_id),
  name: String(r.name),
  description: textOrNull(r.description),
  totalMember: r.total_member === null ? null : Number(r.total_member),
  isMember: Number(r.is_member) === 1,
});

/** Owns `chat_groups` (canonical noun: group) and `group_members`. All writes are idempotent upserts. */
export class GroupRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  upsertGroup(accountId: number, g: Group): number {
    const t = this.now();
    const row = this.db.prepare(`
      INSERT INTO chat_groups (account_id, zalo_group_id, name, description, group_type, creator_uid, avatar_url,
                               total_member, version, created_time, is_member, raw_json, created_at, updated_at)
      VALUES (:acc, :gid, :name, :desc, :type, :creator, :avatar, :total, :version, :created, 1, :raw, :t, :t)
      ON CONFLICT (account_id, zalo_group_id) DO UPDATE SET
        name         = COALESCE(excluded.name, chat_groups.name),
        description  = COALESCE(excluded.description, chat_groups.description),
        group_type   = COALESCE(excluded.group_type, chat_groups.group_type),
        creator_uid  = COALESCE(excluded.creator_uid, chat_groups.creator_uid),
        avatar_url   = COALESCE(excluded.avatar_url, chat_groups.avatar_url),
        total_member = COALESCE(excluded.total_member, chat_groups.total_member),
        version      = COALESCE(excluded.version, chat_groups.version),
        created_time = COALESCE(excluded.created_time, chat_groups.created_time),
        is_member    = 1,
        raw_json     = COALESCE(excluded.raw_json, chat_groups.raw_json),
        updated_at   = excluded.updated_at
      RETURNING id`).get({
      acc: accountId, gid: g.zaloGroupId, name: g.name, desc: g.description, type: g.groupType, creator: g.creatorUid,
      avatar: g.avatarUrl, total: g.totalMember, version: g.version, created: g.createdTime, raw: json(g.raw), t,
    }) as Row;
    return Number(row.id);
  }

  ensureGroup(accountId: number, zaloGroupId: string, name: string | null = null): number {
    return this.upsertGroup(accountId, {
      zaloGroupId, name, description: null, groupType: null, creatorUid: null, avatarUrl: null,
      totalMember: null, version: null, createdTime: null, raw: undefined,
    });
  }

  /** Groups the account is no longer in (absent from getAllGroups). */
  markLeftGroups(accountId: number, currentGroupIds: string[]): number {
    const res = this.db.prepare(`
      UPDATE chat_groups SET is_member = 0, updated_at = ?
      WHERE account_id = ? AND is_member = 1 AND zalo_group_id NOT IN (SELECT value FROM json_each(?))`).run(this.now(), accountId, JSON.stringify(currentGroupIds));
    return Number(res.changes);
  }

  upsertGroupMember(groupId: number, contactId: number, role: GroupMemberRole | null, active: boolean, at: number | null = null): void {
    const t = this.now();
    this.db.prepare(`
      INSERT INTO group_members (group_id, user_id, role, is_active, joined_at, left_at, created_at, updated_at)
      VALUES (:g, :u, COALESCE(:role, 'member'), :active, CASE WHEN :active = 1 THEN :at END, CASE WHEN :active = 0 THEN :at END, :t, :t)
      ON CONFLICT (group_id, user_id) DO UPDATE SET
        role       = COALESCE(:role, group_members.role),
        is_active  = :active,
        joined_at  = CASE WHEN :active = 1 AND group_members.is_active = 0 THEN COALESCE(:at, group_members.joined_at) ELSE group_members.joined_at END,
        left_at    = CASE WHEN :active = 0 AND group_members.is_active = 1 THEN COALESCE(:at, :t)
                          WHEN :active = 1 THEN NULL ELSE group_members.left_at END,
        updated_at = :t`).run({ g: groupId, u: contactId, role, active: active ? 1 : 0, at, t });
  }

  /** After a full member listing: members not present any more become inactive. */
  deactivateMissingMembers(groupId: number, presentContactIds: number[]): number {
    const t = this.now();
    const res = this.db.prepare(`
      UPDATE group_members SET is_active = 0, left_at = COALESCE(left_at, ?), updated_at = ?
      WHERE group_id = ? AND is_active = 1 AND user_id NOT IN (SELECT value FROM json_each(?))`).run(t, t, groupId, JSON.stringify(presentContactIds));
    return Number(res.changes);
  }

  groupIdByZaloId(accountId: number, zaloGroupId: string): number | null {
    const r = this.db.prepare("SELECT id FROM chat_groups WHERE account_id = ? AND zalo_group_id = ?").get(accountId, zaloGroupId) as Row | undefined;
    return r ? Number(r.id) : null;
  }

  getGroup(id: number): StoredGroup | null {
    const r = this.db.prepare(`${SELECT_GROUP} WHERE id = ?`).get(id) as Row | undefined;
    return r ? toStoredGroup(r) : null;
  }

  groupsByZaloId(zaloGroupId: string): StoredGroup[] {
    return (this.db.prepare(`${SELECT_GROUP} WHERE zalo_group_id = ? ORDER BY id`).all(zaloGroupId) as Row[]).map(toStoredGroup);
  }

  /** Groups this account is in first, then by name. */
  allGroups(): StoredGroup[] {
    return (this.db.prepare(`${SELECT_GROUP} ORDER BY is_member DESC, name COLLATE NOCASE, id`).all() as Row[]).map(toStoredGroup);
  }

  /** Members with names: read-only join with `users` (docs/known-violations.md KV-05). */
  listMembers(groupId: number, opts: { activeOnly: boolean; limit: number; offset: number }): StoredGroupMember[] {
    const rows = this.db.prepare(`
      SELECT gm.user_id, u.zalo_uid, COALESCE(u.display_name, u.zalo_name, u.zalo_uid) AS name, gm.role, gm.is_active
      FROM group_members gm JOIN users u ON u.id = gm.user_id
      WHERE gm.group_id = ? ${opts.activeOnly ? "AND gm.is_active = 1" : ""}
      ORDER BY CASE gm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, name COLLATE NOCASE, gm.user_id
      LIMIT ? OFFSET ?`).all(groupId, opts.limit, opts.offset) as Row[];
    return rows.map((r) => ({
      contactId: Number(r.user_id), zaloUid: String(r.zalo_uid), name: String(r.name),
      role: String(r.role) as GroupMemberRole, isActive: Number(r.is_active) === 1,
    }));
  }

  /** The groups a contact is an active member of, groups the account is still in first, with the contact's role. */
  listGroupsOfContact(contactId: number, limit: number): StoredContactGroup[] {
    const rows = this.db.prepare(`
      SELECT g.id, g.zalo_group_id, COALESCE(g.name, g.zalo_group_id) AS name, g.description, g.total_member, g.is_member, gm.role
      FROM group_members gm JOIN chat_groups g ON g.id = gm.group_id
      WHERE gm.user_id = ? AND gm.is_active = 1
      ORDER BY g.is_member DESC, name COLLATE NOCASE, g.id
      LIMIT ?`).all(contactId, limit) as Row[];
    return rows.map((r) => ({ group: toStoredGroup(r), role: String(r.role) as GroupMemberRole }));
  }

  /** How many groups a contact is an active member of. */
  countGroupsOfContact(contactId: number): number {
    const r = this.db.prepare("SELECT COUNT(*) AS n FROM group_members WHERE user_id = ? AND is_active = 1").get(contactId) as Row;
    return Number(r.n);
  }
}
