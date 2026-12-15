import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CreateDraftUseCase, DraftRefusedError } from "../../../../../../src/domains/messaging/drafts/index.ts";
import { GetMessageUseCase, type StoredMessage } from "../../../../../../src/domains/messaging/messages/index.ts";
import { CloudThreadRepository, OutboundRefusedError } from "../../../../../../src/domains/messaging/outbound/index.ts";
import type { OutboundDeps, OutboundOrigin } from "../../../../../../src/domains/messaging/outbound/usecases/execute_outbound_action_usecase.ts";
import { FRIEND_A, FRIEND_B, GROUP_ID, groupMsg, MSG, OWN_ID, userMsg } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { count, memoryDb, one } from "../../../../../support/database_fixture.ts";
import { conversationOf, draftClock, outboundFor } from "../../../../../support/draft_fixture.ts";
import { seedArchive } from "../../../../../support/mcp_fixture.ts";
import { setPolicy } from "../../../../../support/send_policy_fixture.ts";
import { ConversationRepository } from "../../../../../../src/domains/messaging/conversations/index.ts";
import { MessageRepository } from "../../../../../../src/domains/messaging/messages/index.ts";

/** A message FRIEND_A sent, in the 1-1 chat that stands in for "Cloud của tôi" where a test links it. */
const MSG_FRIEND_A = "8000000000902";

/**
 * The send pipeline on the seeded archive, with the send switch read from a real temp config file (on or off).
 * `cloudThreadId` stands in for the account's linked "Cloud của tôi" thread (none when left out).
 */
async function setup(isSendEnabled: boolean, cloudThreadId?: string, isDraftStoreWired = false) {
  const dir = mkdtempSync(join(tmpdir(), "zano-relay-outbound-origin-"));
  const configFile = join(dir, "config.yaml");
  writeFileSync(configFile, `send:\n  enabled: ${isSendEnabled}\n`, { mode: 0o600 });
  const db = memoryDb();
  // a note the owner wrote to the account's own uid: a 1-1 conversation whose thread id is that uid
  await seedArchive(db, [
    userMsg("8000000000901", { uidFrom: "0", idTo: OWN_ID, content: "ghi chú" }),
    userMsg(MSG_FRIEND_A, { content: "chào" }),
    MSG.groupTagsOwner(),
    MSG.groupTagsAll(),
    groupMsg("8000000000105", { uidFrom: "0", content: "tin tự gửi trong nhóm" }),
  ]);
  const clock = draftClock();
  // what bootstrap wires: messaging/drafts stores the draft, a refused draft comes back as the send's refusal
  const saveAsDraft: OutboundDeps["saveAsDraft"] = (input) => {
    const conversation = new ConversationRepository(db, clock.now).getConversation(input.conversationId);
    if (!conversation) throw new OutboundRefusedError("không tìm thấy hội thoại");
    const messageOf = (id: number | null): StoredMessage | null => (id === null ? null : new MessageRepository(db).getStoredMessage(id));
    try {
      const d = new CreateDraftUseCase(db, clock.now).execute({ conversation, text: input.text, mentions: input.mentions, quote: messageOf(input.quoteMessageId), inResponseTo: messageOf(input.inResponseToMessageId), clientLabel: input.clientLabel });
      return { draftId: d.id, expiresAt: d.expiresAt };
    } catch (err) {
      if (err instanceof DraftRefusedError) throw new OutboundRefusedError(err.message);
      throw err;
    }
  };
  // limits high enough for the several sends of one test: this suite is about origins, not limits
  const { outbound, client } = outboundFor(db, clock.now, { perMinute: 100, perHour: 100 }, configFile,
    cloudThreadId === undefined ? undefined : (c) => c.zaloThreadId === cloudThreadId, isDraftStoreWired ? saveAsDraft : undefined);
  const send = (zaloThreadId: string, by: OutboundOrigin) =>
    outbound.execute({ action: "send_message", conversation: conversationOf(db, zaloThreadId), text: "x", mentions: [], quote: null, dryRun: false }, by);
  const origin = (attemptId: number | null) => one<{ origin: string }>(db, "SELECT origin FROM send_attempts WHERE id = ?", attemptId).origin;
  return { db, clock, client, outbound, send, origin, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("the thread with the account's own uid is never written to, whatever the origin or mode (Zalo refuses it, code 114, spike S1)", async () => {
  const s = await setup(true);
  try {
    setPolicy(s.db, OWN_ID, { mode: "auto_send" });
    for (const origin of ["mcp", "owner_ui", "owner_zalo", "system"] as const) {
      const r = await s.send(OWN_ID, { origin });
      assert.equal(r.status, "refused", origin);
      assert.match(r.reason ?? "", origin === "system" ? /Cloud của tôi/ : /chính tài khoản này/, origin);
    }
    assert.equal(s.client.count("sendMessage"), 0);
  } finally {
    s.done();
  }
});

test("the linked \"Cloud của tôi\" is the approval channel: no agent or owner origin writes there, with sending ON and Cho phép (ADR-0007 §6 step 3)", async () => {
  const s = await setup(true, FRIEND_A);
  try {
    setPolicy(s.db, FRIEND_A, { mode: "auto_send" });
    const conversation = conversationOf(s.db, FRIEND_A);
    const msg = message(s.db, MSG_FRIEND_A);
    for (const origin of ["mcp", "owner_ui", "owner_zalo"] as const) {
      const requests = [
        { action: "send_message" as const, conversation, text: "ok", mentions: [], quote: null, dryRun: false },
        { action: "mark_conversation_read" as const, conversation, dryRun: false },
        { action: "react_to_message" as const, message: msg, reaction: "like" as const, dryRun: false },
        { action: "undo_message" as const, message: msg, dryRun: false },
      ];
      for (const req of requests) {
        const r = await s.outbound.execute(req, { origin });
        assert.equal(r.status, "refused", `${origin} ${req.action}`);
        assert.match(r.reason ?? "", /kênh duyệt nháp/);
      }
    }
    assert.equal(s.client.calls.length, 0);
  } finally {
    s.done();
  }
});

test("left unset, isLinkedCloudThread follows the link in cloud_threads once the owner confirmed it: system posts reach that thread only, outside the agents' rate limits", async () => {
  const s = await setup(false);
  try {
    const cloud = conversationOf(s.db, FRIEND_A);
    const clouds = new CloudThreadRepository(s.db);
    clouds.link(cloud.accountId, FRIEND_A, message(s.db, MSG_FRIEND_A).id, 1);
    // linked but not confirmed on the page: it may be a person's chat, so nothing of Zano-relay's goes there
    const early = await s.send(FRIEND_A, { origin: "system" });
    assert.equal(early.status, "refused");
    assert.match(early.reason ?? "", /Cloud của tôi/);
    // and no agent writes there either: it is refused as the approval channel, not by the switch
    assert.match((await s.send(FRIEND_A, { origin: "mcp" })).reason ?? "", /kênh duyệt nháp/);
    assert.equal(clouds.confirm(cloud.accountId, 2, 999), false, "another link time (a stale page) confirms nothing");
    assert.equal(clouds.confirm(cloud.accountId, 2, 1), true);
    for (let i = 0; i < 3; i++) assert.equal((await s.send(FRIEND_A, { origin: "system" })).status, "sent");
    assert.equal((await s.send(FRIEND_A, { origin: "mcp" })).status, "refused");
    const away = await s.send(FRIEND_B, { origin: "system" });
    assert.equal(away.status, "refused");
    assert.match(away.reason ?? "", /Cloud của tôi/);
    assert.equal(count(s.db, "send_attempts", "origin = 'system' AND status = 'sent'"), 3);
    // a new link (a new line typed) needs a new confirmation
    clouds.link(cloud.accountId, FRIEND_A, null, 3);
    assert.equal((await s.send(FRIEND_A, { origin: "system" })).status, "refused");
  } finally {
    s.done();
  }
});

test("a notice waiting its turn in the pacer when the owner undoes the link (Bỏ nối) is refused, never sent to the old thread", async () => {
  const s = await setup(false);
  try {
    const cloud = conversationOf(s.db, FRIEND_A);
    const clouds = new CloudThreadRepository(s.db);
    clouds.link(cloud.accountId, FRIEND_A, null, 1);
    clouds.confirm(cloud.accountId, 2);
    const { outbound, client } = outboundFor(s.db, Date.now, { perMinute: 100, perHour: 100 }, undefined, undefined, undefined, async () => {
      clouds.unlink(cloud.accountId);
    });
    const r = await outbound.execute({ action: "send_message", conversation: cloud, text: "Nháp K7M · …", mentions: [], quote: null, dryRun: false }, { origin: "system" });
    assert.equal(r.status, "refused");
    assert.match(r.reason ?? "", /bỏ nối/);
    assert.equal(client.count("sendMessage"), 0);
  } finally {
    s.done();
  }
});

test("a notice waiting in the pacer when Cloud is linked to another thread, confirmed or not, is refused (review 0.1.1, N12)", async () => {
  for (const isConfirmedAgain of [false, true]) {
    const s = await setup(false);
    try {
      const cloud = conversationOf(s.db, FRIEND_A);
      const clouds = new CloudThreadRepository(s.db);
      clouds.link(cloud.accountId, FRIEND_A, null, 1);
      clouds.confirm(cloud.accountId, 2);
      const { outbound, client } = outboundFor(s.db, Date.now, { perMinute: 100, perHour: 100 }, undefined, undefined, undefined, async () => {
        clouds.link(cloud.accountId, FRIEND_B, null, 3);
        if (isConfirmedAgain) clouds.confirm(cloud.accountId, 4);
      });
      const r = await outbound.execute({ action: "send_message", conversation: cloud, text: "Nháp K7M · …", mentions: [], quote: null, dryRun: false }, { origin: "system" });
      assert.equal(r.status, "refused", `confirmed again: ${isConfirmedAgain}`);
      assert.equal(client.count("sendMessage"), 0);
    } finally {
      s.done();
    }
  }
});

test("Zano-relay's own notices (origin system) reach the linked Cloud thread with sending OFF and whatever its mode or hidden flag; any other target is refused", async () => {
  // FRIEND_A's chat stands in for the linked "Cloud của tôi" thread
  const s = await setup(false, FRIEND_A);
  try {
    for (const change of [{ mode: "blocked" as const }, { mode: "draft_only" as const }, { mode: null, isHiddenFromMcp: true }]) {
      setPolicy(s.db, FRIEND_A, change);
      const r = await s.send(FRIEND_A, { origin: "system" });
      assert.equal(r.status, "sent", `${JSON.stringify(change)}: ${r.reason ?? ""}`);
      assert.equal(s.origin(r.attemptId), "system");
    }
    // an agent is still refused there (sending OFF)
    assert.equal((await s.send(FRIEND_A, { origin: "mcp" })).status, "refused");
    // a system send anywhere else is refused, even to a Cho phép conversation
    setPolicy(s.db, FRIEND_B, { mode: "auto_send" });
    const other = await s.send(FRIEND_B, { origin: "system" });
    assert.equal(other.status, "refused");
    assert.match(other.reason ?? "", /Cloud của tôi/);
    assert.equal(s.origin(other.attemptId), "system");
    assert.equal(s.client.count("sendMessage"), 3);
  } finally {
    s.done();
  }
});

test("without a linked Cloud thread every system send is refused, with sending ON and a Cho phép target", async () => {
  const s = await setup(true);
  try {
    setPolicy(s.db, FRIEND_A, { mode: "auto_send" });
    const r = await s.send(FRIEND_A, { origin: "system" });
    assert.equal(r.status, "refused");
    assert.match(r.reason ?? "", /Cloud của tôi/);
    assert.equal(s.client.count("sendMessage"), 0);
  } finally {
    s.done();
  }
});

test("the owner answering ok in Cloud (origin owner_zalo) is treated like owner_ui: it passes the switch and Chỉ nháp, but Chặn refuses it", async () => {
  const s = await setup(false);
  try {
    // sending OFF and the default Chỉ nháp: the agent's send is not sent (no draft store wired here, so refused), both owner origins go out
    assert.equal((await s.send(FRIEND_A, { origin: "mcp" })).status, "refused");
    for (const origin of ["owner_ui", "owner_zalo"] as const) {
      const r = await s.send(FRIEND_A, { origin });
      assert.equal(r.status, "sent", `${origin}: ${r.reason ?? ""}`);
      assert.equal(s.origin(r.attemptId), origin);
    }
    // hidden from agents only: the owner still sends
    setPolicy(s.db, FRIEND_A, { isHiddenFromMcp: true });
    assert.equal((await s.send(FRIEND_A, { origin: "owner_zalo" })).status, "sent");
    setPolicy(s.db, FRIEND_A, { mode: "blocked", isHiddenFromMcp: false });
    for (const origin of ["owner_ui", "owner_zalo"] as const) {
      const r = await s.send(FRIEND_A, { origin });
      assert.equal(r.status, "refused", origin);
      assert.match(r.reason ?? "", /Chặn/, origin);
    }
    // a chat with no stored name: the reason (shown on the page and in Cloud) never names it by its Zalo id (review 0.1.1, N3)
    s.db.prepare("UPDATE users SET display_name = NULL, zalo_name = NULL WHERE zalo_uid = ?").run(FRIEND_A);
    s.db.prepare("UPDATE conversations SET title = NULL WHERE zalo_thread_id = ?").run(FRIEND_A);
    assert.equal(conversationOf(s.db, FRIEND_A).name, FRIEND_A, "the name falls back to the id");
    const unnamed = await s.send(FRIEND_A, { origin: "owner_zalo" });
    assert.match(unnamed.reason ?? "", /^hội thoại này đang ở chế độ Chặn/);
    assert.ok(!(unnamed.reason ?? "").includes(FRIEND_A));
    assert.equal(s.client.count("sendMessage"), 3);
  } finally {
    s.done();
  }
});

const message = (db: ReturnType<typeof memoryDb>, msgId: string): StoredMessage => {
  const r = new GetMessageUseCase(db).execute(msgId);
  if (r.status !== "found") throw new Error(`no message ${msgId}`);
  return r.value;
};

test("an agent's send_message into Chỉ nháp becomes a draft, with sending OFF: nothing reaches Zalo, no send attempt, the draft records send_message", async () => {
  const s = await setup(false, undefined, true);
  try {
    const r = await s.send(FRIEND_A, { origin: "mcp" });
    assert.equal(r.status, "drafted", r.reason ?? "");
    assert.equal(r.attemptId, null);
    assert.match(r.reason ?? "", /lưu thành nháp, chưa gửi/);
    assert.ok(r.draft && r.draft.draftId > 0);
    assert.equal(s.client.count("sendMessage"), 0);
    assert.equal(count(s.db, "send_attempts"), 0);
    assert.deepEqual({ ...one<Record<string, unknown>>(s.db, "SELECT status, text, created_via, client_label, trigger_kind FROM drafts WHERE id = ?", r.draft?.draftId ?? null) },
      { status: "pending", text: "x", created_via: "send_message", client_label: "test-agent", trigger_kind: "direct" });
  } finally {
    s.done();
  }
});

test("Chỉ nháp: dry_run: true previews and saves nothing; a non-text write is refused (drafts are text only); without a draft store the send is refused", async () => {
  const s = await setup(true, undefined, true);
  try {
    const conv = conversationOf(s.db, FRIEND_A);
    const dry = await s.outbound.execute({ action: "send_message", conversation: conv, text: "x", mentions: [], quote: null, dryRun: true });
    assert.equal(dry.status, "dry_run");
    assert.match(dry.reason ?? "", /sẽ thành nháp/);
    assert.equal(count(s.db, "drafts"), 0);
    const read = await s.outbound.execute({ action: "mark_conversation_read", conversation: conv, dryRun: false });
    assert.equal(read.status, "refused");
    assert.match(read.reason ?? "", /nháp chỉ có chữ/);
    assert.equal(count(s.db, "drafts"), 0);
  } finally {
    s.done();
  }
  const bare = await setup(true);
  try {
    const r = await bare.send(FRIEND_A, { origin: "mcp" });
    assert.equal(r.status, "refused");
    assert.match(r.reason ?? "", /không lưu được nháp/);
  } finally {
    bare.done();
  }
});

test("a needs_answer group in Cho phép: an answer to a message that tags the owner is sent; to one that does not (@All) it becomes a draft", async () => {
  const s = await setup(true, undefined, true);
  try {
    setPolicy(s.db, GROUP_ID, { mode: "auto_send", groupTrigger: "needs_answer" });
    const group = conversationOf(s.db, GROUP_ID);
    const answer = (msgId: string) => s.outbound.execute({ action: "send_message", conversation: group, text: "ok", mentions: [], quote: null, inResponseTo: message(s.db, msgId), dryRun: false });
    const tagged = await answer("8000000000103");
    assert.equal(tagged.status, "sent", tagged.reason ?? "");
    const all = await answer("8000000000104");
    assert.equal(all.status, "drafted", all.reason ?? "");
    assert.equal(one<{ trigger_kind: string }>(s.db, "SELECT trigger_kind FROM drafts WHERE id = ?", all.draft?.draftId ?? null).trigger_kind, "needs_answer");
    assert.equal(s.client.count("sendMessage"), 1);
    // a Chặn conversation refuses the send outright, no draft
    setPolicy(s.db, GROUP_ID, { mode: "blocked" });
    assert.equal((await answer("8000000000104")).status, "refused");
    assert.equal(count(s.db, "drafts"), 1);
  } finally {
    s.done();
  }
});

test("group in_response_to > 24 h: allowed in draft_only, auto_send and dry_run; missing, wrong-conversation and self-sent anchors stay refused", async () => {
  const s = await setup(true, undefined, true);
  try {
    const group = conversationOf(s.db, GROUP_ID);
    const oldAnchor = message(s.db, "8000000000103");
    const otherConvMsg = message(s.db, MSG_FRIEND_A);
    const selfGroupMsg = message(s.db, "8000000000105");
    // advance clock 48 hours past the anchor
    s.clock.advance(48 * 3_600_000);

    // 1. draft_only + >24h anchor -> drafted; dry_run -> dry_run (not refused)
    const dryDraft = await s.outbound.execute({ action: "send_message", conversation: group, text: "7h nhé", mentions: [], quote: null, inResponseTo: oldAnchor, dryRun: true });
    assert.equal(dryDraft.status, "dry_run", dryDraft.reason ?? "");
    assert.match(dryDraft.reason ?? "", /sẽ thành nháp/);
    const drafted = await s.outbound.execute({ action: "send_message", conversation: group, text: "7h nhé", mentions: [], quote: oldAnchor, inResponseTo: oldAnchor, dryRun: false });
    assert.equal(drafted.status, "drafted", drafted.reason ?? "");
    assert.ok(drafted.draft?.draftId);

    // 2. missing in_response_to in draft_only -> refused, without 24h wording
    const missingDraft = await s.outbound.execute({ action: "send_message", conversation: group, text: "x", mentions: [], quote: null, dryRun: false });
    assert.equal(missingDraft.status, "refused");
    assert.match(missingDraft.reason ?? "", /cần in_response_to/);
    assert.doesNotMatch(missingDraft.reason ?? "", /24 giờ/);

    // 3. auto_send + >24h anchor -> sent cleanly (including quote > 24h); dry_run -> dry_run (not refused)
    setPolicy(s.db, GROUP_ID, { mode: "auto_send", groupTrigger: "mention_only" });
    const dryDirect = await s.outbound.execute({ action: "send_message", conversation: group, text: "ok", mentions: [], quote: null, inResponseTo: oldAnchor, dryRun: true });
    assert.equal(dryDirect.status, "dry_run", dryDirect.reason ?? "");
    const sent = await s.outbound.execute({ action: "send_message", conversation: group, text: "ok", mentions: [], quote: oldAnchor, inResponseTo: oldAnchor, dryRun: false });
    assert.equal(sent.status, "sent", sent.reason ?? "");
    assert.equal(s.client.count("sendMessage"), 1);

    // 4. missing in_response_to in auto_send -> refused, without 24h wording
    const missingDirect = await s.outbound.execute({ action: "send_message", conversation: group, text: "x", mentions: [], quote: null, dryRun: false });
    assert.equal(missingDirect.status, "refused");
    assert.match(missingDirect.reason ?? "", /cần in_response_to/);
    assert.doesNotMatch(missingDirect.reason ?? "", /24 giờ/);

    // 5. wrong conversation in_response_to -> refused
    const wrongConv = await s.outbound.execute({ action: "send_message", conversation: group, text: "x", mentions: [], quote: null, inResponseTo: otherConvMsg, dryRun: false });
    assert.equal(wrongConv.status, "refused");
    assert.match(wrongConv.reason ?? "", /in_response_to thuộc hội thoại khác/);

    // 6. self-sent in_response_to -> refused
    const selfSent = await s.outbound.execute({ action: "send_message", conversation: group, text: "x", mentions: [], quote: null, inResponseTo: selfGroupMsg, dryRun: false });
    assert.equal(selfSent.status, "refused");
    assert.match(selfSent.reason ?? "", /in_response_to phải là tin nhắn người khác gửi đến/);
  } finally {
    s.done();
  }
});
