import { test } from "node:test";
import assert from "node:assert/strict";
import { RawMessageService } from "../../../../../../src/domains/messaging/outbound/services/raw_message_service.ts";

test("an @token counts only where it stands on its own: '@An' is not inside '@Anh'", () => {
  assert.equal(RawMessageService.tokenIndex("@Anh và @An nhé", "@An", 0), 8);
  assert.equal(RawMessageService.tokenIndex("chào @Anh", "@An", 0), -1);
  assert.equal(RawMessageService.tokenIndex("@An, @An", "@An", 3), 5);
});

test("a raw payload is a zca-js message only with its ids, type and time", () => {
  assert.equal(RawMessageService.isRawTMessage({ msgId: "1", cliMsgId: "2", uidFrom: "3", msgType: "webchat", ts: "4" }), true);
  assert.equal(RawMessageService.isRawTMessage({ msgId: "1", msgType: "sync:36" }), false);
  assert.equal(RawMessageService.isRawTMessage(null), false);
});
