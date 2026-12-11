import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { MessageUndoMapper } from "../../../../../../src/domains/messaging/messages/adapters/message_undo_mapper.ts";
import { FRIEND_A, undo } from "../../../../../fixtures/zalo_payload_fixture.ts";

const { fromZaloUndo: mapUndo } = MessageUndoMapper;

describe("event mappers", () => {
  test("undo points at the recalled message", () => {
    const u = mapUndo(undo("9200000000001", "8000000000001", "18000000000001"));
    assert.equal(u.targetMsgId, "8000000000001");
    assert.equal(u.targetCliMsgId, "18000000000001");
    assert.equal(u.actorUid, FRIEND_A);
    assert.equal(u.eventMsgId, "9200000000001");
    assert.equal(u.threadType, "user");
  });
});
