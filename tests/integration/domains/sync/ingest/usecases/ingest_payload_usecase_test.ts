import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { MessageMapper, MessageUndoMapper, ReactionMapper } from "../../../../../../src/domains/messaging/messages/index.ts";
import { ZaloEventMapper } from "../../../../../../src/domains/directory/zalo_events/index.ts";
import type { SyncedConversation, SyncedMessage } from "../../../../../../src/shared/zalo/zalo_client_model.ts";
import { FRIEND_A, FRIEND_B, GROUP_ID, groupEvent, MSG, OWN_ID, reaction, T0, undo, userMsg } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { count, one } from "../../../../../support/database_fixture.ts";
import { ingestSetup as setup } from "../../../../../support/ingest_fixture.ts";
import { IngestPayloadUseCase, type NewMessage } from "../../../../../../src/domains/sync/ingest/index.ts";

const { fromZaloMessage: mapZaloMessage, fromSyncedMessage: mapSyncedMessage } = MessageMapper;
const mapReaction = ReactionMapper.fromZaloReaction;
const mapUndo = MessageUndoMapper.fromZaloUndo;
const mapGroupEvent = ZaloEventMapper.fromGroupEvent;

describe("message upserts", () => {
  test("same payload twice → one message, one attachment; update changes fields", () => {
    const { db, ingestor } = setup();
    ingestor.message(mapZaloMessage(MSG.photo(), "listen"));
    ingestor.message(mapZaloMessage(MSG.photo(), "cloud_history"));
    assert.equal(count(db, "messages"), 1);
    assert.equal(count(db, "attachments"), 1);
    const row = one<{ source: string; kind: string }>(db, "SELECT source, kind FROM messages");
    assert.equal(row.source, "listen", "first source wins");
    assert.equal(ingestor.counters.messagesInserted, 1);
    assert.equal(ingestor.counters.messagesUpdated, 0, "identical re-delivery is not an update (D5)");
    // update path: new thumb URL arrives later
    const changed = MSG.photo();
    (changed.data.content as { thumb: string }).thumb = "https://f21-zpc.zdn.vn/thumb/1111/photo-v2.jpg";
    ingestor.message(mapZaloMessage(changed, "listen"));
    assert.equal(one<{ thumb_url: string }>(db, "SELECT thumb_url FROM attachments").thumb_url, "https://f21-zpc.zdn.vn/thumb/1111/photo-v2.jpg");
    assert.equal(count(db, "attachments"), 1);
  });

  test("conversation and sender are created; is_self and raw JSON stored; last_message_at tracks max", () => {
    const { db, ingestor } = setup();
    ingestor.message(mapZaloMessage(MSG.selfText(), "listen"));
    ingestor.message(mapZaloMessage(MSG.text(), "listen"));
    const conv = one<{ thread_type: string; zalo_thread_id: string; last_message_at: number }>(db, "SELECT * FROM conversations");
    assert.equal(conv.thread_type, "user");
    assert.equal(conv.zalo_thread_id, FRIEND_A);
    assert.equal(conv.last_message_at, Number(MSG.selfText().data.ts));
    assert.equal(count(db, "messages", "is_self = 1"), 1);
    const raw = JSON.parse(one<{ raw_json: string }>(db, "SELECT raw_json FROM messages WHERE is_self = 0").raw_json) as { msgId: string };
    assert.equal(raw.msgId, "8000000000001");
  });

  test("reply links to the quoted message in either arrival order", () => {
    const a = setup();
    a.ingestor.message(mapZaloMessage(MSG.text(), "listen"));
    a.ingestor.message(mapZaloMessage(MSG.reply(), "listen"));
    const orig = one<{ id: number }>(a.db, "SELECT id FROM messages WHERE msg_id = '8000000000001'").id;
    assert.equal(one<{ reply_to_message_id: number }>(a.db, "SELECT reply_to_message_id FROM messages WHERE msg_id = '8000000000009'").reply_to_message_id, orig);
    const b = setup();
    b.ingestor.message(mapZaloMessage(MSG.reply(), "listen"));
    b.ingestor.message(mapZaloMessage(MSG.text(), "listen"));
    const orig2 = one<{ id: number }>(b.db, "SELECT id FROM messages WHERE msg_id = '8000000000001'").id;
    assert.equal(one<{ reply_to_message_id: number }>(b.db, "SELECT reply_to_message_id FROM messages WHERE msg_id = '8000000000009'").reply_to_message_id, orig2);
  });

  test("mentions are stored once", () => {
    const { db, ingestor } = setup();
    ingestor.message(mapZaloMessage(MSG.groupText(), "listen"));
    ingestor.message(mapZaloMessage(MSG.groupText(), "listen"));
    assert.equal(count(db, "message_mentions"), 1);
  });

  test("content change on a live message is kept as an 'edit' revision", () => {
    const { db, ingestor } = setup();
    ingestor.message(mapZaloMessage(userMsg("8000000000050", { content: "bản cũ" }), "listen"));
    ingestor.message(mapZaloMessage(userMsg("8000000000050", { content: "bản mới" }), "listen"));
    assert.equal(one<{ content_text: string }>(db, "SELECT content_text FROM messages").content_text, "bản mới");
    const ev = one<{ event_type: string; previous_content_text: string }>(db, "SELECT event_type, previous_content_text FROM message_events");
    assert.deepEqual({ ...ev }, { event_type: "edit", previous_content_text: "bản cũ" });
    assert.equal(ingestor.counters.edits, 1);
  });

  test("a lossy phone-sync copy never degrades a listener row (review #1)", () => {
    const { db, ingestor } = setup();
    ingestor.message(mapZaloMessage(MSG.link(), "listen", OWN_ID));
    const before = one<Record<string, unknown>>(db, "SELECT kind, msg_type, sent_at, content_text, content_json, raw_json, content_source FROM messages");
    const conv = { threadId: FRIEND_A, type: 0, lastTs: 0, lastMsgId: "8000000000008", lastCliMsgId: "1", respondedByMe: false, partition: "p", messages: [] } satisfies SyncedConversation;
    const synced = { msgId: "8000000000008", cliMsgId: "1", uidFrom: FRIEND_A, ts: 1, msgType: 38, status: 4,
      content: JSON.stringify({ title: "Thời tiết Đà Nẵng", description: "Dự báo 7 ngày", href: "https://thoitiet.vn/da-nang" }) } satisfies SyncedMessage;
    const mapped = mapSyncedMessage(conv, synced, OWN_ID);
    assert.ok(mapped);
    ingestor.messagesBatch([mapped]);
    const after = one<Record<string, unknown>>(db, "SELECT kind, msg_type, sent_at, content_text, content_json, raw_json, content_source FROM messages");
    assert.deepEqual({ ...after }, { ...before });
    assert.equal(after.content_source, "listen");
    assert.equal(count(db, "message_events", "event_type = 'edit'"), 0, "format difference is not an edit");
    assert.equal(count(db, "attachments"), 1);
    assert.equal(ingestor.counters.messagesUpdated, 0);
  });

  test("a lower-ranked copy does not change ttl either (round 2 #3)", () => {
    const { db, ingestor } = setup();
    ingestor.message(mapZaloMessage(userMsg("8000000000060", { content: "tự huỷ", ttl: 86_400_000 }), "listen", OWN_ID));
    const conv = { threadId: FRIEND_A, type: 0, lastTs: 0, lastMsgId: "8000000000060", lastCliMsgId: "1", respondedByMe: false, partition: "p", messages: [] } satisfies SyncedConversation;
    const synced = { msgId: "8000000000060", cliMsgId: "c8000000000060", uidFrom: FRIEND_A, ts: 1, msgType: 1, status: 4, content: "tự huỷ", meta: { ttl: 60_000, attachs: [], mentions: [] } } satisfies SyncedMessage;
    const mapped = mapSyncedMessage(conv, synced, OWN_ID);
    assert.ok(mapped);
    assert.equal(mapped.ttl, 60_000);
    ingestor.messagesBatch([mapped]);
    assert.equal(one<{ ttl: number }>(db, "SELECT ttl FROM messages").ttl, 86_400_000);
    // an equal-or-higher-ranked change still updates it
    ingestor.message(mapZaloMessage(userMsg("8000000000060", { content: "tự huỷ", ttl: 3_600_000 }), "cloud_history", OWN_ID));
    assert.equal(one<{ ttl: number }>(db, "SELECT ttl FROM messages").ttl, 3_600_000);
  });

  test("a phone-sync message without a global id and its real-id copy are one row, in either order (round 2 #2)", () => {
    const conv = { threadId: FRIEND_A, type: 0, lastTs: 0, lastMsgId: "0", lastCliMsgId: "c8000000000001", respondedByMe: false, partition: "p", messages: [] } satisfies SyncedConversation;
    const synced = { msgId: "0", cliMsgId: "c8000000000001", uidFrom: FRIEND_A, ts: 1, msgType: 1, status: 4, content: "Chào anh" } satisfies SyncedMessage;
    const phone = mapSyncedMessage(conv, synced, OWN_ID);
    assert.ok(phone);
    assert.equal(phone.msgId, `cli:${FRIEND_A}:c8000000000001`);

    // phone sync first, then the listener delivers it with the real id → the placeholder row is renamed and upgraded
    const a = setup();
    a.ingestor.messagesBatch([phone]);
    a.ingestor.message(mapZaloMessage(MSG.text(), "listen", OWN_ID));
    assert.equal(count(a.db, "messages"), 1);
    const row = one<{ msg_id: string; source: string; content_source: string; content_text: string }>(a.db, "SELECT msg_id, source, content_source, content_text FROM messages");
    assert.deepEqual({ ...row }, { msg_id: "8000000000001", source: "phone_sync", content_source: "listen", content_text: "Chào anh, hôm nay trời đẹp quá! Đi Đà Nẵng không?" });
    assert.equal(count(a.db, "message_events", "event_type = 'edit'"), 0);
    assert.equal(count(a.db, "messages_fts"), 1);
    // a reply quoting the real id links to that row
    a.ingestor.message(mapZaloMessage(MSG.reply(), "listen", OWN_ID));
    assert.equal(count(a.db, "messages", "reply_to_message_id IS NOT NULL"), 1);

    // real id first, then the phone-sync copy without one → no second row, listener content kept
    const b = setup();
    b.ingestor.message(mapZaloMessage(MSG.text(), "listen", OWN_ID));
    b.ingestor.messagesBatch([phone]);
    assert.equal(count(b.db, "messages"), 1);
    assert.deepEqual({ ...one<Record<string, unknown>>(b.db, "SELECT msg_id, content_source FROM messages") }, { msg_id: "8000000000001", content_source: "listen" });

    // same cliMsgId from another sender (the owner) in the same conversation is a different message
    const c = setup();
    c.ingestor.messagesBatch([phone]);
    c.ingestor.message(mapZaloMessage(userMsg("8000000000077", { uidFrom: "0", idTo: FRIEND_A, cliMsgId: "c8000000000001", content: "khác" }), "listen", OWN_ID));
    assert.equal(count(c.db, "messages"), 2);
    assert.equal(count(c.db, "messages", "msg_id LIKE 'cli:%'"), 1);
  });

  test("a listener/cloud payload upgrades a phone-sync row without recording an edit", () => {
    const { db, ingestor } = setup();
    const conv = { threadId: FRIEND_A, type: 0, lastTs: 0, lastMsgId: "8000000000001", lastCliMsgId: "1", respondedByMe: false, partition: "p", messages: [] } satisfies SyncedConversation;
    const synced = { msgId: "8000000000001", cliMsgId: "1", uidFrom: FRIEND_A, ts: 1, msgType: 1, status: 4, content: "Chào anh" } satisfies SyncedMessage;
    const mapped = mapSyncedMessage(conv, synced, OWN_ID);
    assert.ok(mapped);
    ingestor.messagesBatch([mapped]);
    ingestor.message(mapZaloMessage(MSG.text(), "cloud_history", OWN_ID));
    const row = one<{ content_source: string; source: string; content_text: string; sent_at: number }>(db, "SELECT content_source, source, content_text, sent_at FROM messages");
    assert.deepEqual({ ...row }, { content_source: "cloud_history", source: "phone_sync", content_text: "Chào anh, hôm nay trời đẹp quá! Đi Đà Nẵng không?", sent_at: Number(MSG.text().data.ts) });
    assert.equal(count(db, "message_events", "event_type = 'edit'"), 0);
    assert.equal(ingestor.counters.messagesUpdated, 1);
  });
});

describe("reactions and undo", () => {
  test("reaction rows are idempotent and link to the message, even when they arrive first", () => {
    const { db, ingestor } = setup();
    const r = mapReaction(reaction("9100000000001", ["8000000000001"]));
    ingestor.reactions(r);
    ingestor.reactions(r);
    assert.equal(count(db, "reactions"), 1);
    assert.equal(one<{ message_id: number | null }>(db, "SELECT message_id FROM reactions").message_id, null);
    ingestor.message(mapZaloMessage(MSG.text(), "listen"));
    const mid = one<{ id: number }>(db, "SELECT id FROM messages").id;
    assert.equal(one<{ message_id: number }>(db, "SELECT message_id FROM reactions").message_id, mid);
  });

  test("undo soft-deletes, keeps original content, and is idempotent", () => {
    const { db, ingestor } = setup();
    ingestor.message(mapZaloMessage(MSG.text(), "listen"));
    const u = mapUndo(undo("9200000000001", "8000000000001", "18000000000001"));
    ingestor.undo(u);
    ingestor.undo(u);
    const m = one<{ is_deleted: number; deleted_at: number; content_text: string }>(db, "SELECT is_deleted, deleted_at, content_text FROM messages");
    assert.equal(m.is_deleted, 1);
    assert.equal(m.deleted_at, u.occurredAt);
    assert.equal(m.content_text, "Chào anh, hôm nay trời đẹp quá! Đi Đà Nẵng không?");
    assert.equal(count(db, "message_events", "event_type = 'undo'"), 1);
    assert.equal(one<{ previous_content_text: string }>(db, "SELECT previous_content_text FROM message_events").previous_content_text, m.content_text);
    // re-delivery of the original (e.g. cloud history) must not resurrect it
    ingestor.message(mapZaloMessage(MSG.text(), "cloud_history"));
    assert.equal(one<{ is_deleted: number }>(db, "SELECT is_deleted FROM messages").is_deleted, 1);
  });

  test("undo that arrives before its message is applied when the message lands", () => {
    const { db, ingestor } = setup();
    ingestor.undo(mapUndo(undo("9200000000001", "8000000000001", "18000000000001")));
    ingestor.message(mapZaloMessage(MSG.text(), "cloud_history"));
    assert.equal(one<{ is_deleted: number }>(db, "SELECT is_deleted FROM messages").is_deleted, 1);
    assert.match(one<{ previous_content_text: string }>(db, "SELECT previous_content_text FROM message_events").previous_content_text, /trời đẹp/);
  });
});

describe("group events + sync_state", () => {
  test("join/leave events update membership; same event twice is stored once", () => {
    const { db, ingestor, contacts, groups, accountId } = setup();
    const join = mapGroupEvent(groupEvent("join", [{ id: FRIEND_B, dName: "Trần Thị Bích" }]));
    ingestor.zaloEvent(join);
    ingestor.zaloEvent(join);
    assert.equal(count(db, "zalo_events"), 1);
    const gid = groups.groupIdByZaloId(accountId, GROUP_ID) ?? -1;
    const uid = contacts.contactIdByZaloUid(accountId, FRIEND_B) ?? -1;
    assert.equal(one<{ is_active: number }>(db, "SELECT is_active FROM group_members WHERE group_id = ? AND user_id = ?", gid, uid).is_active, 1);
    ingestor.zaloEvent(mapGroupEvent(groupEvent("leave", [{ id: FRIEND_B, dName: "Trần Thị Bích" }], join.occurredAt + 1)));
    assert.equal(one<{ is_active: number }>(db, "SELECT is_active FROM group_members WHERE group_id = ? AND user_id = ?", gid, uid).is_active, 0);
  });
});

describe("new-message hook (webhook notifications)", () => {
  test("only first inserts are reported, after COMMIT", () => {
    const { db, accountId } = setup();
    const seen: NewMessage[][] = [];
    const ingestor = new IngestPayloadUseCase(db, accountId, Date.now, { onNewMessages: (list) => seen.push(list) });
    ingestor.message(mapZaloMessage(MSG.text(), "listen", OWN_ID));
    assert.equal(seen.length, 1);
    const first = seen[0]?.[0];
    assert.equal(first?.source, "listen");
    assert.equal(first?.zaloThreadId, FRIEND_A);
    assert.equal(first?.isSelf, false);
    ingestor.message(mapZaloMessage(MSG.text(), "cloud_history", OWN_ID)); // the same msgId again: not new
    assert.equal(seen.length, 1);
    // a catch-up page, newest first: both rows are reported, in page order
    const newer = userMsg("8000000000901", { content: "x", ts: String(T0 + 9_000_000) });
    const older = userMsg("8000000000902", { content: "y", ts: String(T0 + 8_000_000) });
    ingestor.messagesBatch([newer, older].map((m) => mapZaloMessage(m, "old_messages", OWN_ID)));
    assert.deepEqual(seen[1]?.map((m) => m.sentAt), [T0 + 9_000_000, T0 + 8_000_000]);
    assert.equal(count(db, "messages"), 3);
  });

  test("nothing is reported for a rolled-back transaction", () => {
    const { db, accountId } = setup();
    const seen: NewMessage[][] = [];
    const ingestor = new IngestPayloadUseCase(db, accountId, Date.now, { onNewMessages: (list) => seen.push(list) });
    assert.throws(() => ingestor.messagesBatch([mapZaloMessage(MSG.text(), "listen", OWN_ID)], () => { throw new Error("abort"); }));
    assert.equal(seen.length, 0);
    ingestor.message(mapZaloMessage(MSG.groupText(), "listen", OWN_ID));
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.length, 1, "the rolled-back row was not carried over");
  });

  test("messagesBatchSkippingRefused isolates a row fault without duplicate hooks or counter drift, and rethrows non-row faults", () => {
    const { db, accountId } = setup();
    const seenNew: string[][] = [];
    const seenAttach: number[] = [];
    const ingestor = new IngestPayloadUseCase(db, accountId, Date.now, {
      onNewMessages: (list) => seenNew.push(list.map((x) => `${x.zaloThreadId}:${x.sentAt}`)),
      onAttachmentsStored: (id) => seenAttach.push(id),
    });

    const m1 = mapZaloMessage(MSG.photo(), "phone_sync", OWN_ID);
    const m2Bad = { ...mapZaloMessage(MSG.text(), "phone_sync", OWN_ID), msgId: "8000000000099", ttl: 18446744073709552000 };
    const m3 = mapZaloMessage(userMsg("8000000000199", { content: "ok", ts: String(T0 + 500_000) }), "phone_sync", OWN_ID);
    m3.attachments = [...m1.attachments];

    assert.deepEqual(ingestor.messagesBatchSkippingRefused([]), { count: 0, reasons: new Map() });
    const skipped = ingestor.messagesBatchSkippingRefused([m1, m2Bad, m3]);
    assert.equal(skipped.count, 1);
    assert.equal(skipped.reasons.get("cannot store REAL value in INTEGER column messages.ttl"), 1);
    assert.equal(count(db, "messages"), 2);
    assert.equal(ingestor.counters.messagesInserted, 2, "counters restored after batch rollback");
    assert.deepEqual(seenNew, [[`${FRIEND_A}:${m1.sentAt}`, `${FRIEND_A}:${m3.sentAt}`]], "one report after the one commit, the committed rows only, never the refused one or the rolled-back first try");
    assert.equal(seenAttach.length, 2, "attachment hooks match committed rows only");

    // non-row fault (SQLite trigger calling UDF / disk full) is rethrown at once and leaves no drifted counters/hooks
    db.function("fail_non_row", () => { throw Object.assign(new Error("database or disk is full"), { errcode: 13 }); });
    db.exec("CREATE TRIGGER tr_non_row BEFORE INSERT ON messages WHEN NEW.msg_id = '8000000000299' BEGIN SELECT fail_non_row(); END;");
    const m4 = mapZaloMessage(userMsg("8000000000299", { content: "fail-db", ts: String(T0 + 600_000) }), "phone_sync", OWN_ID);
    assert.throws(() => ingestor.messagesBatchSkippingRefused([m4]), /database or disk is full/);
    assert.equal(ingestor.counters.messagesInserted, 2);
    assert.equal(seenNew.length, 1);

    // structural constraints (TRIGGER 1811, FK 787) are NOT swallowed by messagesBatchSkippingRefused
    db.exec("CREATE TRIGGER tr_abort BEFORE INSERT ON messages WHEN NEW.msg_id = '8000000000399' BEGIN SELECT RAISE(ABORT, 'trigger refused'); END;");
    const m5 = mapZaloMessage(userMsg("8000000000399", { content: "fail-trig", ts: String(T0 + 700_000) }), "phone_sync", OWN_ID);
    assert.throws(() => ingestor.messagesBatchSkippingRefused([m5]), /trigger refused/);
    assert.equal(ingestor.counters.messagesInserted, 2);
  });

  test("an error thrown by a hook after the commit is never taken for a refused message: nothing is written again (F6)", () => {
    const { db, accountId } = setup();
    let calls = 0;
    const ingestor = new IngestPayloadUseCase(db, accountId, Date.now, {
      onNewMessages: () => {
        calls++;
        throw Object.assign(new Error("CHECK constraint failed: raised by a hook"), { errcode: 275 });
      },
    });
    const m = mapZaloMessage(MSG.text(), "phone_sync", OWN_ID);
    assert.throws(() => ingestor.messagesBatchSkippingRefused([m]), /raised by a hook/);
    assert.equal(calls, 1, "the hook ran once: the batch was not tried again as if a row had been refused");
    assert.equal(count(db, "messages"), 1, "what committed stays");
    assert.equal(ingestor.counters.messagesInserted, 1);
  });

  test("a refused message rolls back alone: its counters, its new conversation and its pending hooks go with it, the others stay (F5)", () => {
    const { db, accountId } = setup();
    const seen: string[] = [];
    const ingestor = new IngestPayloadUseCase(db, accountId, Date.now, { onNewMessages: (list) => seen.push(...list.map((x) => x.zaloThreadId)) });
    db.function("fail_check", () => { throw Object.assign(new Error("CHECK constraint failed: simulated"), { errcode: 275 }); });
    db.exec("CREATE TRIGGER tr_check BEFORE INSERT ON messages WHEN NEW.msg_id = '8000000000777' BEGIN SELECT fail_check(); END;");
    const ok1 = mapZaloMessage(MSG.text(), "phone_sync", OWN_ID);
    const bad = { ...mapZaloMessage(userMsg("8000000000777", { content: "bad", ts: String(T0 + 1_000) }), "phone_sync", OWN_ID), zaloThreadId: FRIEND_B };
    const ok2 = mapZaloMessage(userMsg("8000000000778", { content: "ok", ts: String(T0 + 2_000) }), "phone_sync", OWN_ID);
    const before = count(db, "conversations");
    const skipped = ingestor.messagesBatchSkippingRefused([ok1, bad, ok2]);
    assert.equal(skipped.count, 1);
    assert.equal(ingestor.counters.messagesInserted, 2, "the refused message is not counted");
    assert.equal(count(db, "messages"), 2);
    assert.equal(count(db, "conversations", "zalo_thread_id = ?", FRIEND_B), 0, "the conversation made for the refused message is rolled back with it");
    assert.ok(count(db, "conversations") >= before);
    assert.ok(!seen.includes(FRIEND_B), "no hook for the refused message");
  });

  test("messagesBatchSkippingRefused never catches errors thrown by onNewMessages or onAttachmentsStored hooks (F6)", () => {
    const { db, accountId } = setup();
    let newHookCalls = 0;
    const onNew = new IngestPayloadUseCase(db, accountId, Date.now, {
      onNewMessages: () => {
        newHookCalls++;
        // use ERR_INVALID_ARG_TYPE (a code isRowFault returns true for!) to prove flushHooks sits outside try/catch
        throw Object.assign(new TypeError("hook failed"), { code: "ERR_INVALID_ARG_TYPE" });
      },
    });
    const mBatch = mapZaloMessage(userMsg("8000000000401", { content: "ok", ts: String(T0 + 800_000) }), "phone_sync", OWN_ID);
    assert.throws(() => onNew.messagesBatchSkippingRefused([mBatch]), /hook failed/);
    assert.equal(newHookCalls, 1, "batch hook is never retried as a single-row write");
    assert.equal(count(db, "messages"), 1, "committed row stays stored");

    let attachHookCalls = 0;
    const onAttach = new IngestPayloadUseCase(db, accountId, Date.now, {
      onAttachmentsStored: () => {
        attachHookCalls++;
        throw Object.assign(new Error("attach hook constraint-like"), { errcode: 3091 });
      },
    });
    const mBad = { ...mapZaloMessage(MSG.text(), "phone_sync", OWN_ID), msgId: "8000000000402", ttl: 18446744073709552000 };
    const mPhoto = { ...mapZaloMessage(MSG.photo(), "phone_sync", OWN_ID), msgId: "8000000000403", sentAt: T0 + 900_000 };
    assert.throws(() => onAttach.messagesBatchSkippingRefused([mBad, mPhoto]), /attach hook constraint-like/);
    assert.equal(attachHookCalls, 1, "single-row fallback hook is not swallowed as a row fault");
    assert.equal(count(db, "messages"), 2);
  });
});
