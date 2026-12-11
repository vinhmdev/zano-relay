import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { ZaloEventMapper } from "../../../../../../src/domains/directory/zalo_events/adapters/zalo_event_mapper.ts";
import { FRIEND_B, friendAdd, groupEvent, STRANGER, T0 } from "../../../../../fixtures/zalo_payload_fixture.ts";

const { fromGroupEvent: mapGroupEvent, fromFriendEvent: mapFriendEvent } = ZaloEventMapper;

describe("event mappers", () => {
  test("group events: join/leave/admin produce membership changes; update renames", () => {
    const join = mapGroupEvent(groupEvent("join", [{ id: FRIEND_B, dName: "Trần Thị Bích" }]));
    assert.equal(join.category, "group");
    assert.equal(join.eventType, "join");
    assert.equal(join.occurredAt, T0 + 900_000);
    assert.deepEqual(join.membership.map((x) => [x.zaloUid, x.change]), [[FRIEND_B, "join"]]);
    assert.equal(mapGroupEvent(groupEvent("leave", [{ id: FRIEND_B, dName: "B" }])).membership[0]?.change, "leave");
    assert.equal(mapGroupEvent(groupEvent("add_admin", [{ id: FRIEND_B, dName: "B" }])).membership[0]?.change, "promote");
    const upd = mapGroupEvent(groupEvent("update", [], T0, "Gia đình mới"));
    assert.equal(upd.groupName, "Gia đình mới");
    assert.deepEqual(upd.membership, []);
    // same payload → same dedupe key (idempotent), different payload → different key
    assert.equal(join.dedupeKey, mapGroupEvent(groupEvent("join", [{ id: FRIEND_B, dName: "Trần Thị Bích" }])).dedupeKey);
    assert.notEqual(join.dedupeKey, upd.dedupeKey);
  });

  test("friend event", () => {
    const e = mapFriendEvent(friendAdd(STRANGER), 123);
    assert.equal(e.category, "friend");
    assert.equal(e.eventType, "add");
    assert.equal(e.zaloThreadId, STRANGER);
    assert.equal(e.occurredAt, 123);
  });
});
