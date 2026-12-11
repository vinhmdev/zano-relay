import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { GroupMapper } from "../../../../../../src/domains/directory/groups/adapters/group_mapper.ts";
import { FRIEND_A, GROUP_ID, GROUPS, OWN_ID, STRANGER } from "../../../../../fixtures/zalo_payload_fixture.ts";

const { fromGroupInfo: mapGroupInfo } = GroupMapper;

describe("entity mappers", () => {
  test("group info → group row + members with roles", () => {
    const g = GROUPS[GROUP_ID];
    assert.ok(g);
    const { group, members } = mapGroupInfo(g);
    assert.equal(group.name, "Gia đình 🏡");
    assert.equal(group.totalMember, 3);
    const roles = Object.fromEntries(members.map((m) => [m.zaloUid, m.role]));
    assert.deepEqual(roles, { [OWN_ID]: "owner", [FRIEND_A]: "admin", [STRANGER]: "member" });
  });
});
