import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { GroupMapper } from "../../../../../../src/domains/directory/groups/index.ts";
import { FRIEND_A, GROUP_ID, GROUPS } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { count, one } from "../../../../../support/database_fixture.ts";
import { ingestSetup as setup } from "../../../../../support/ingest_fixture.ts";

const mapGroupInfo = GroupMapper.fromGroupInfo;

describe("entity upserts are idempotent", () => {
  test("group + members; conversations unique on (account, thread id, type)", () => {
    const { db, contacts, groups, conversations, accountId } = setup();
    const g = GROUPS[GROUP_ID];
    assert.ok(g);
    const { group, members } = mapGroupInfo(g);
    const gid = groups.upsertGroup(accountId, group);
    assert.equal(groups.upsertGroup(accountId, group), gid);
    for (let i = 0; i < 2; i++) {
      for (const m of members) groups.upsertGroupMember(gid, contacts.ensureContact(accountId, m.zaloUid, m.displayName), m.role, true);
    }
    assert.equal(count(db, "group_members", "group_id = ?", gid), 3);
    const c1 = conversations.ensureConversation(accountId, "group", GROUP_ID, { groupId: gid }, null);
    const c2 = conversations.ensureConversation(accountId, "group", GROUP_ID, { groupId: gid }, null);
    assert.equal(c1, c2);
    assert.equal(count(db, "conversations"), 1);
    // leave → inactive with left_at; re-join → active again
    const uid = contacts.contactIdByZaloUid(accountId, FRIEND_A) ?? -1;
    groups.upsertGroupMember(gid, uid, null, false, 111);
    assert.deepEqual({ ...one<Record<string, unknown>>(db, "SELECT is_active, left_at, role FROM group_members WHERE group_id = ? AND user_id = ?", gid, uid) }, { is_active: 0, left_at: 111, role: "admin" });
    groups.upsertGroupMember(gid, uid, null, true, 222);
    assert.deepEqual({ ...one<Record<string, unknown>>(db, "SELECT is_active, left_at, joined_at FROM group_members WHERE group_id = ? AND user_id = ?", gid, uid) }, { is_active: 1, left_at: null, joined_at: 222 });
  });
});
