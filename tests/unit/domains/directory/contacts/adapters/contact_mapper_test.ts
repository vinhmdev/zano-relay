import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { ContactMapper } from "../../../../../../src/domains/directory/contacts/adapters/contact_mapper.ts";
import { FRIEND_A, FRIENDS, MEMBER_PROFILES, SELF_PROFILE, STRANGER } from "../../../../../fixtures/zalo_payload_fixture.ts";

const { fromUser: mapUser, fromGroupMemberProfile: mapMemberProfile } = ContactMapper;

describe("entity mappers", () => {
  test("friend user", () => {
    const u = mapUser(FRIENDS[0] ?? SELF_PROFILE, "friend");
    assert.equal(u.zaloUid, FRIEND_A);
    assert.equal(u.displayName, "Nguyễn Văn Đạt");
    assert.equal(u.isFriend, true);
    assert.equal(u.phoneNumber, null);
  });

  test("member profile strips the _0 version suffix", () => {
    const p = MEMBER_PROFILES[STRANGER];
    assert.ok(p);
    assert.equal(mapMemberProfile(p).zaloUid, STRANGER);
  });
});
