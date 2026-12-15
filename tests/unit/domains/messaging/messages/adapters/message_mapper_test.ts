import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { MessageMapper } from "../../../../../../src/domains/messaging/messages/adapters/message_mapper.ts";
import { FRIEND_A, FRIEND_B, GROUP_ID, groupMsg, MSG, OWN_ID, phoneSync, STRANGER, T0 } from "../../../../../fixtures/zalo_payload_fixture.ts";

const { kindFromListenerType, fromSyncedMessage: mapSyncedMessage, fromZaloMessage: mapZaloMessage } = MessageMapper;

describe("message mapper (listener / cloud history payloads)", () => {
  test("plain text 1-1 message", () => {
    const m = mapZaloMessage(MSG.text(), "listen");
    assert.equal(m.threadType, "user");
    assert.equal(m.zaloThreadId, FRIEND_A);
    assert.equal(m.senderUid, FRIEND_A);
    assert.equal(m.senderName, "Nguyễn Văn Đạt");
    assert.equal(m.msgId, "8000000000001");
    assert.equal(m.cliMsgId, "c8000000000001");
    assert.equal(m.kind, "text");
    assert.equal(m.msgType, "webchat");
    assert.equal(m.contentText, "Chào anh, hôm nay trời đẹp quá! Đi Đà Nẵng không?");
    assert.equal(m.contentJson, null);
    assert.equal(m.sentAt, T0);
    assert.equal(m.isSelf, false);
    assert.equal(m.source, "listen");
    assert.deepEqual(m.attachments, []);
    assert.equal((m.raw as { msgId: string }).msgId, "8000000000001");
  });

  test("message sent by the owner from another device", () => {
    const m = mapZaloMessage(MSG.selfText(), "listen");
    assert.equal(m.isSelf, true);
    assert.equal(m.senderUid, OWN_ID);
    assert.equal(m.zaloThreadId, FRIEND_A);
  });

  test("cloud-history message whose uidFrom is the owner is is_self even when msg.isSelf is false (review #9)", () => {
    const fromOwner = groupMsg("7000000000099", { uidFrom: OWN_ID, content: "tin tôi gửi từ điện thoại" });
    assert.equal(fromOwner.isSelf, false, "zca-js sets isSelf only for uidFrom '0'");
    assert.equal(mapZaloMessage(fromOwner, "cloud_history", OWN_ID).isSelf, true);
    assert.equal(mapZaloMessage(fromOwner, "cloud_history").isSelf, false, "without ownId only msg.isSelf counts");
    assert.equal(mapZaloMessage(groupMsg("7000000000098", { uidFrom: FRIEND_A }), "cloud_history", OWN_ID).isSelf, false);
  });

  test("sticker keeps ids and gets a sticker attachment", () => {
    const m = mapZaloMessage(MSG.sticker(), "listen");
    assert.equal(m.kind, "sticker");
    assert.equal(m.contentText, null);
    assert.deepEqual(JSON.parse(m.contentJson ?? "{}"), { id: 21410, catId: 10442, type: 7 });
    assert.equal(m.attachments.length, 1);
    assert.equal(m.attachments[0]?.kind, "sticker");
    assert.equal(m.attachments[0]?.fileName, "sticker:10442/21410");
  });

  test("photo: url, thumb, hd, dimensions, caption", () => {
    const m = mapZaloMessage(MSG.photo(), "listen");
    assert.equal(m.kind, "photo");
    assert.equal(m.contentText, "Ảnh biển Mỹ Khê");
    const a = m.attachments[0];
    assert.ok(a);
    assert.equal(a.url, "https://f21-zpc.zdn.vn/jpg/1111/photo.jpg");
    assert.equal(a.thumbUrl, "https://f21-zpc.zdn.vn/thumb/1111/photo.jpg");
    assert.equal(a.hdUrl, "https://f21-zpc.zdn.vn/hd/1111/photo.jpg");
    assert.equal(a.width, 1280);
    assert.equal(a.height, 960);
  });

  test("file: name, extension, size, checksum", () => {
    const m = mapZaloMessage(MSG.file(), "listen");
    assert.equal(m.kind, "file");
    const a = m.attachments[0];
    assert.ok(a);
    assert.equal(a.fileName, "Hợp đồng thuê nhà.pdf");
    assert.equal(a.fileExt, "pdf");
    assert.equal(a.fileSize, 248331);
    assert.equal(a.checksum, "9f86d081884c7d65");
    assert.equal(a.url, "https://f9-zpc.zdn.vn/2222/hop-dong.pdf");
    assert.equal(m.contentText, "Hợp đồng thuê nhà.pdf");
  });

  test("video and voice: duration and dimensions", () => {
    const v = mapZaloMessage(MSG.video(), "listen").attachments[0];
    assert.equal(v?.durationMs, 15500);
    assert.equal(v?.width, 720);
    assert.equal(v?.height, 1280);
    const voice = mapZaloMessage(MSG.voice(), "listen");
    assert.equal(voice.kind, "voice");
    assert.equal(voice.attachments[0]?.durationMs, 4200);
    assert.equal(voice.attachments[0]?.url, "https://voice.zdn.vn/4444.m4a");
  });

  test("link preview becomes searchable text + link attachment", () => {
    const m = mapZaloMessage(MSG.link(), "listen");
    assert.equal(m.kind, "link");
    assert.match(m.contentText ?? "", /Thời tiết Đà Nẵng/);
    assert.match(m.contentText ?? "", /https:\/\/thoitiet\.vn\/da-nang/);
    assert.equal(m.attachments[0]?.kind, "link");
  });

  test("quote / reply reference", () => {
    const m = mapZaloMessage(MSG.reply(), "listen");
    assert.deepEqual(m.quote, { msgId: "8000000000001", cliMsgId: "18000000000001", senderUid: FRIEND_A, text: "Chào anh, hôm nay trời đẹp quá! Đi Đà Nẵng không?" });
    assert.equal(m.isSelf, true);
  });

  test("group message with mention", () => {
    const m = mapZaloMessage(MSG.groupText(), "cloud_history");
    assert.equal(m.threadType, "group");
    assert.equal(m.zaloThreadId, GROUP_ID);
    assert.deepEqual(m.mentions, [{ uid: STRANGER, pos: 0, len: 9, type: 0 }]);
    assert.equal(m.source, "cloud_history");
  });

  test("unknown msgType falls back to text/other but keeps the raw type", () => {
    assert.equal(kindFromListenerType("chat.something.new", "hi"), "text");
    assert.equal(kindFromListenerType("chat.something.new", { a: 1 }), "other");
  });
});

describe("phone sync mapper (api.syncMessages)", () => {
  test("text, missing global id, and photo with attachments", () => {
    const res = phoneSync();
    const conv = res.conversations[0];
    assert.ok(conv);
    const [a, b, c] = conv.messages.map((m) => mapSyncedMessage(conv, m, OWN_ID));
    assert.equal(a?.kind, "text");
    assert.equal(a?.contentText, "Bích đây, mai đi học nhóm không?");
    assert.equal(a?.msgType, "sync:1");
    assert.equal(a?.source, "phone_sync");
    assert.equal(a?.zaloThreadId, FRIEND_B);
    assert.equal(b?.msgId, `cli:${OWN_ID}:16000000000002`);
    assert.equal(b?.isSelf, true);
    assert.equal(c?.kind, "photo");
    assert.equal(c?.attachments[0]?.url, "https://f21-zpc.zdn.vn/jpg/5555.jpg");
    assert.equal(c?.attachments[0]?.width, 800);
  });

  test("unresolved conversation id is skipped", () => {
    const conv = phoneSync().conversations[1];
    assert.ok(conv);
    assert.equal(mapSyncedMessage(conv, { msgId: "1", cliMsgId: "1", uidFrom: null, ts: 1, msgType: 1, status: 4, content: "x" }, OWN_ID), null);
  });

  test("phone sync normalizes unsafe integer fields (ttl = 2^64-1, mentions, attachments) and drops unusable ts", () => {
    const conv = phoneSync().conversations[0];
    assert.ok(conv);
    const baseMsg = { msgId: "9001", cliMsgId: "9001", uidFrom: FRIEND_B, ts: T0, msgType: 1, status: 4, content: "hi" };

    const withUnsafeTtl = mapSyncedMessage(conv, {
      ...baseMsg,
      meta: {
        ttl: 18446744073709552000,
        attachs: [{ type: "file", title: "a.bin", params: JSON.stringify({ fileSize: 18446744073709552000, width: 100, height: 1e20, duration: "abc" }) }],
        mentions: [
          { uid: FRIEND_B, pos: 0, len: 5, type: 18446744073709552000 },
          { uid: FRIEND_B, pos: 18446744073709552000, len: 5, type: 0 },
        ],
      },
    }, OWN_ID);
    assert.ok(withUnsafeTtl);
    assert.equal(withUnsafeTtl.ttl, null);
    assert.deepEqual(withUnsafeTtl.mentions, [{ uid: FRIEND_B, pos: 0, len: 5, type: null }]);
    assert.equal(withUnsafeTtl.attachments[0]?.fileSize, null);
    assert.equal(withUnsafeTtl.attachments[0]?.width, 100);
    assert.equal(withUnsafeTtl.attachments[0]?.height, null);
    assert.equal(withUnsafeTtl.attachments[0]?.durationMs, null);

    assert.equal(mapSyncedMessage(conv, { ...baseMsg, ts: 18446744073709552000 }, OWN_ID), null);
    assert.equal(mapSyncedMessage(conv, { ...baseMsg, ts: Number.NaN }, OWN_ID), null);
    assert.equal(mapSyncedMessage(conv, { ...baseMsg, ts: Number.POSITIVE_INFINITY }, OWN_ID), null);
  });

  test("phone sync: a time beyond what a JavaScript Date holds (8.64e15 ms) is no usable time; 8.64e15 itself, 0 and below stay", () => {
    const conv = phoneSync().conversations[0];
    assert.ok(conv);
    const baseMsg = { msgId: "9002", cliMsgId: "9002", uidFrom: FRIEND_B, ts: T0, msgType: 1, status: 4, content: "hi" };
    const at = (ts: number) => mapSyncedMessage(conv, { ...baseMsg, ts }, OWN_ID);

    assert.equal(at(8.64e15 + 1), null, "one ms above the largest Date: skipped");
    assert.equal(at(Number.MAX_SAFE_INTEGER), null);
    assert.equal(at(-8.64e15 - 1)?.sentAt, -8.64e15 - 1, "below the lowest Date: left as it was (only the upper bound is judged)");
    assert.equal(at(8.64e15)?.sentAt, 8.64e15, "exactly the largest Date: kept");
    assert.ok(Number.isFinite(new Date(at(8.64e15)?.sentAt ?? Number.NaN).getTime()));
    assert.equal(at(0)?.sentAt, 0);
    assert.equal(at(-1)?.sentAt, -1);
  });

  test("a live message is never dropped by the time bound: the live mapper keeps it, with a time of 0 when there is none", () => {
    const live = MSG.text();
    assert.equal(mapZaloMessage({ ...live, data: { ...live.data, ts: "not a time" } }, "listen").sentAt, 0);
    assert.equal(mapZaloMessage({ ...live, data: { ...live.data, ts: "9000000000000000" } }, "listen").msgId, live.data.msgId);
  });
});
