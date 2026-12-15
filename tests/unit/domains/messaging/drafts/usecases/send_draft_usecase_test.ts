import { test } from "node:test";
import assert from "node:assert/strict";
import { CreateDraftUseCase } from "../../../../../../src/domains/messaging/drafts/usecases/create_draft_usecase.ts";
import { SendDraftUseCase } from "../../../../../../src/domains/messaging/drafts/usecases/send_draft_usecase.ts";
import { ListDraftsUseCase } from "../../../../../../src/domains/messaging/drafts/usecases/list_drafts_usecase.ts";
import { DraftConflictError, DraftStaleError } from "../../../../../../src/domains/messaging/drafts/models/draft_model.ts";
import { GetMessageUseCase, MessageMapper } from "../../../../../../src/domains/messaging/messages/index.ts";
import { IngestPayloadUseCase } from "../../../../../../src/domains/sync/ingest/index.ts";
import type { ResolvedConfig } from "../../../../../../src/shared/config/app_config.ts";
import { FRIEND_A, GROUP_ID, MSG, OWN_ID, userMsg } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { count, memoryDb, one } from "../../../../../support/database_fixture.ts";
import { conversationOf, DRAFT_NOW, draftClock, outboundFor } from "../../../../../support/draft_fixture.ts";
import { seedArchive } from "../../../../../support/mcp_fixture.ts";
import { setPolicy } from "../../../../../support/send_policy_fixture.ts";

async function setup(send: Partial<ResolvedConfig["send"]> = {}) {
  const db = memoryDb();
  // a group message that tags the owner: a group draft answers it (in_response_to), as mention_only groups require
  const accountId = await seedArchive(db, [MSG.groupTagsOwner()]);
  const clock = draftClock();
  const { outbound, client } = outboundFor(db, clock.now, send);
  const tag = new GetMessageUseCase(db).execute("8000000000103");
  const create = (text: string, zaloThreadId = FRIEND_A, mentions: string[] = []) => new CreateDraftUseCase(db, clock.now).execute({
    conversation: conversationOf(db, zaloThreadId), text, mentions, quote: null, clientLabel: null,
    inResponseTo: zaloThreadId === GROUP_ID && tag.status === "found" ? tag.value : null,
  });
  const sender = new SendDraftUseCase(db, outbound, clock.now);
  return { db, accountId, clock, client, create, sender };
}

test("the owner's send goes out with sending OFF in a draft_only conversation (the default), audited as origin owner_ui with the draft id", async () => {
  const s = await setup();
  const d = s.create("Hẹn 7h nhé");
  const r = await s.sender.execute({ id: d.id, version: d.version, text: d.text, confirmStale: false });
  assert.equal(r.status, "sent", r.reason ?? "");
  assert.equal(r.draft.status, "sent");
  assert.equal(r.draft.decidedVia, "owner_ui");
  assert.equal(r.draft.sendAttemptId, r.sendAttemptId);
  assert.equal(s.client.count("sendMessage"), 1);
  assert.equal((s.client.calls[0]?.args[0] as { msg: string }).msg, "Hẹn 7h nhé");
  assert.deepEqual({ ...one<Record<string, unknown>>(s.db, "SELECT status, origin, draft_id, action FROM send_attempts WHERE id = ?", r.sendAttemptId) },
    { status: "sent", origin: "owner_ui", draft_id: d.id, action: "send_message" });
  // the sent message is stored like any other send
  assert.equal(count(s.db, "messages", "source = 'sent' AND content_text = 'Hẹn 7h nhé'"), 1);
});

test("edited before sending: the owner's text is sent, the agent's version is kept; a mention whose @token was removed is dropped", async () => {
  const s = await setup();
  const d = s.create("@Lê Khách 7h nhé", GROUP_ID, ["Lê Khách"]);
  const r = await s.sender.execute({ id: d.id, version: 1, text: "8h nhé cả nhà", confirmStale: false });
  assert.equal(r.status, "sent", r.reason ?? "");
  assert.deepEqual([r.draft.text, r.draft.originalText], ["8h nhé cả nhà", "@Lê Khách 7h nhé"]);
  const sent = s.client.calls[0]?.args[0] as { msg: string; mentions?: unknown[] };
  assert.equal(sent.msg, "8h nhé cả nhà");
  assert.equal(sent.mentions, undefined);
});

test("Chặn stops the owner's send too: a draft of a conversation blocked since stays pending, nothing sent; hidden does not matter to the owner", async () => {
  const s = await setup();
  const d = s.create("Hẹn 7h nhé");
  setPolicy(s.db, FRIEND_A, { mode: "blocked" });
  const r = await s.sender.execute({ id: d.id, version: d.version, text: d.text, confirmStale: false });
  assert.equal(r.status, "refused");
  assert.match(r.reason ?? "", /Chặn/);
  assert.equal(r.draft.status, "pending");
  assert.equal(s.client.count("sendMessage"), 0);
  // "Ẩn khỏi agent" hides the conversation from agents only: the owner still sends there
  setPolicy(s.db, FRIEND_A, { mode: null, isHiddenFromMcp: true });
  const again = await s.sender.execute({ id: d.id, version: r.draft.version, text: d.text, confirmStale: false });
  assert.equal(again.status, "sent", again.reason ?? "");
});

test("rate limits apply to the owner's sends too: over the limit the draft goes back to pending with the owner's text, nothing sent", async () => {
  const s = await setup({ perMinute: 2 });
  const drafts = [s.create("một"), s.create("hai"), s.create("ba")];
  const statuses = [];
  for (const d of drafts) statuses.push((await s.sender.execute({ id: d.id, version: 1, text: `${d.text}!`, confirmStale: false })).status);
  assert.deepEqual(statuses, ["sent", "sent", "refused"]);
  assert.equal(s.client.count("sendMessage"), 2);
  const third = one<{ status: string; text: string; decided_via: string | null; version: number }>(s.db, "SELECT status, text, decided_via, version FROM drafts WHERE id = ?", drafts[2]?.id ?? 0);
  assert.deepEqual({ ...third }, { status: "pending", text: "ba!", decided_via: null, version: 3 });
  assert.match(one<{ reason: string }>(s.db, "SELECT reason FROM send_attempts WHERE status = 'refused'").reason, /rate_limited/);
  assert.equal(count(s.db, "send_attempts", "origin = 'owner_ui'"), 3);
});

test("send.dry_run: nothing is sent, the attempt is dry_run, the draft stays pending to send later", async () => {
  const s = await setup({ dryRun: true });
  const d = s.create("thử");
  const r = await s.sender.execute({ id: d.id, version: 1, text: "thử", confirmStale: false });
  assert.equal(r.status, "dry_run");
  assert.equal(r.draft.status, "pending");
  assert.equal(s.client.count("sendMessage"), 0);
  assert.equal(count(s.db, "send_attempts", "status = 'dry_run' AND origin = 'owner_ui'"), 1);
});

test("newer messages from other people after the draft: refused until the owner confirms; a wrong or old version is a conflict; a double click sends once", async () => {
  const s = await setup();
  const d = s.create("Ok anh");
  s.clock.advance(60_000);
  new IngestPayloadUseCase(s.db, s.accountId).message(MessageMapper.fromZaloMessage(userMsg("8000000000777", { content: "Thôi để mai", ts: String(DRAFT_NOW + 30_000) }), "listen", OWN_ID));
  await assert.rejects(s.sender.execute({ id: d.id, version: 1, text: d.text, confirmStale: false }), (e: unknown) => e instanceof DraftStaleError && e.newerMessageCount === 1);
  await assert.rejects(s.sender.execute({ id: d.id, version: 2, text: d.text, confirmStale: true }), DraftConflictError);
  assert.equal(s.client.count("sendMessage"), 0);
  const [a, b] = await Promise.allSettled([
    s.sender.execute({ id: d.id, version: 1, text: d.text, confirmStale: true }),
    s.sender.execute({ id: d.id, version: 1, text: d.text, confirmStale: true }),
  ]);
  assert.equal(a.status, "fulfilled");
  assert.equal(b.status, "rejected");
  assert.ok(b.status === "rejected" && b.reason instanceof DraftConflictError);
  assert.equal(s.client.count("sendMessage"), 1, "sent once");
  await assert.rejects(s.sender.execute({ id: d.id, version: 3, text: d.text, confirmStale: true }), /không còn chờ duyệt \(trạng thái: sent\)/);
});

test("a Zalo error marks the draft failed (it may have arrived: never resent by itself)", async () => {
  const s = await setup();
  s.client.failures.sendMessage = [new Error("Zalo lỗi 500")];
  const d = s.create("x");
  const r = await s.sender.execute({ id: d.id, version: 1, text: "x", confirmStale: false });
  assert.equal(r.status, "failed");
  assert.equal(r.reason, "Zalo lỗi 500");
  assert.equal(r.draft.status, "failed");
  assert.equal(r.draft.sendAttemptId, r.sendAttemptId);
});

test("a draft left 'sending' by a process that died mid-send reads as failed after 10 minutes, and the next write records it (review 1)", async () => {
  const s = await setup();
  const d = s.create("x");
  // the claim committed, then the page process died before the result was written
  s.db.prepare("UPDATE drafts SET status = 'sending', version = 2, updated_at = ? WHERE id = ?").run(s.clock.now(), d.id);
  const list = new ListDraftsUseCase(s.db, s.clock.now);
  const statusNow = () => list.execute({ view: null, statuses: null, conversationId: null, afterId: null, limit: 10 })[0]?.draft.status;
  assert.equal(statusNow(), "sending", "a send may still be running");
  s.clock.advance(10 * 60_000);
  assert.equal(statusNow(), "failed", "the owner sees Gửi lỗi and checks Zalo before resending");
  assert.equal(list.execute({ view: "open", statuses: null, conversationId: null, afterId: null, limit: 10 }).length, 0);
  assert.equal(count(s.db, "drafts", "status = 'sending'"), 1, "a read writes nothing");
  s.create("tiếp");
  assert.equal(count(s.db, "drafts", "status = 'failed'"), 1, "a write path recorded it");
});

test("group draft answering an anchor older than 24 h (with quote > 24 h): created pending in draft_only and owner approval sends cleanly", async () => {
  const s = await setup();
  // advance clock 48 h past the seeded group message that tags the owner
  s.clock.advance(48 * 3_600_000);
  const anchor = new GetMessageUseCase(s.db).execute("8000000000103");
  if (anchor.status !== "found") throw new Error("missing anchor");
  const d = new CreateDraftUseCase(s.db, s.clock.now).execute({
    conversation: conversationOf(s.db, GROUP_ID), text: "Dạ 7h anh về ạ", mentions: [], quote: anchor.value,
    inResponseTo: anchor.value, clientLabel: "test-agent",
  });
  assert.equal(d.status, "pending");
  assert.equal(d.inResponseToMessageId, anchor.value.id);
  const r = await s.sender.execute({ id: d.id, version: d.version, text: d.text, confirmStale: false });
  assert.equal(r.status, "sent", r.reason ?? "");
  assert.equal(r.draft.status, "sent");
  assert.equal(s.client.count("sendMessage"), 1);
  const sent = s.client.calls[0]?.args[0] as { msg: string; quote?: { msgId: string; ts: string } };
  assert.equal(sent.msg, "Dạ 7h anh về ạ");
  assert.equal(sent.quote?.msgId, "8000000000103");
});
