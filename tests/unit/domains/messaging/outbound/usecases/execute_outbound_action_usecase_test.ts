import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CreateDraftUseCase, DraftRefusedError } from "../../../../../../src/domains/messaging/drafts/index.ts";
import { GetMessageUseCase, type StoredMessage } from "../../../../../../src/domains/messaging/messages/index.ts";
import { OutboundRefusedError } from "../../../../../../src/domains/messaging/outbound/index.ts";
import type { OutboundDeps, OutboundOrigin } from "../../../../../../src/domains/messaging/outbound/usecases/execute_outbound_action_usecase.ts";
import { FRIEND_A, FRIEND_B, GROUP_ID, MSG, OWN_ID, userMsg } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { count, memoryDb, one } from "../../../../../support/database_fixture.ts";
import { conversationOf, draftClock, outboundFor } from "../../../../../support/draft_fixture.ts";
import { seedArchive } from "../../../../../support/mcp_fixture.ts";
import { setPolicy } from "../../../../../support/send_policy_fixture.ts";
import { ConversationRepository } from "../../../../../../src/domains/messaging/conversations/index.ts";
import { MessageRepository } from "../../../../../../src/domains/messaging/messages/index.ts";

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
  await seedArchive(db, [userMsg("8000000000901", { uidFrom: "0", idTo: OWN_ID, content: "ghi chú" }), MSG.groupTagsOwner(), MSG.groupTagsAll()]);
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
  return { db, client, outbound, send, origin, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("the account's own uid is not \"Cloud của tôi\" here: an agent's send to it follows its mode like any 1-1 chat (Cloud is a separate thread)", async () => {
  const s = await setup(true);
  try {
    setPolicy(s.db, OWN_ID, { mode: "auto_send" });
    const r = await s.send(OWN_ID, { origin: "mcp" });
    assert.equal(r.status, "sent", r.reason ?? "");
    assert.doesNotMatch(r.reason ?? "", /Cloud/);
  } finally {
    s.done();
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
