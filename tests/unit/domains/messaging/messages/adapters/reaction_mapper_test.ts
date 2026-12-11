import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { ReactionMapper } from "../../../../../../src/domains/messaging/messages/adapters/reaction_mapper.ts";
import { FRIEND_A, reaction } from "../../../../../fixtures/zalo_payload_fixture.ts";

const { fromZaloReaction: mapReaction } = ReactionMapper;

describe("event mappers", () => {
  test("reaction with several targets → one row per target", () => {
    const rows = mapReaction(reaction("9100000000001", ["8000000000001", "8000000000002"]));
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((r) => r.targetMsgId), ["8000000000001", "8000000000002"]);
    assert.equal(rows[0]?.icon, "/-heart");
    assert.equal(rows[0]?.reactionType, 3);
    assert.equal(rows[0]?.eventMsgId, "9100000000001");
    assert.equal(rows[0]?.threadType, "user");
    assert.equal(rows[0]?.reactorUid, FRIEND_A);
  });
});
