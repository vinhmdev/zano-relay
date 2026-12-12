import { test } from "node:test";
import assert from "node:assert/strict";
import { CreateDraftUseCase } from "../../../../../../src/domains/messaging/drafts/usecases/create_draft_usecase.ts";
import { DiscardDraftUseCase } from "../../../../../../src/domains/messaging/drafts/usecases/discard_draft_usecase.ts";
import { EditDraftUseCase } from "../../../../../../src/domains/messaging/drafts/usecases/edit_draft_usecase.ts";
import { ListDraftsUseCase } from "../../../../../../src/domains/messaging/drafts/usecases/list_drafts_usecase.ts";
import { GetDraftUseCase } from "../../../../../../src/domains/messaging/drafts/usecases/get_draft_usecase.ts";
import { DraftConflictError, DraftRefusedError } from "../../../../../../src/domains/messaging/drafts/models/draft_model.ts";
import { GetMessageUseCase, MessageMapper, type StoredMessage } from "../../../../../../src/domains/messaging/messages/index.ts";
import { IngestPayloadUseCase } from "../../../../../../src/domains/sync/ingest/index.ts";
import { FRIEND_A, FRIEND_B, GROUP_ID, MSG, OWN_ID, userMsg } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { count, memoryDb, one } from "../../../../../support/database_fixture.ts";
import { conversationOf, draftClock } from "../../../../../support/draft_fixture.ts";
import { seedArchive } from "../../../../../support/mcp_fixture.ts";
import { setPolicy } from "../../../../../support/send_policy_fixture.ts";

const message = (db: ReturnType<typeof memoryDb>, msgId: string): StoredMessage => {
  const r = new GetMessageUseCase(db).execute(msgId);
  if (r.status !== "found") throw new Error(`no message ${msgId}`);
  return r.value;
};

async function setup() {
  const db = memoryDb();
  await seedArchive(db, [MSG.groupTagsOwner(), MSG.groupTagsAll()]);
  const clock = draftClock();
  let seed = 0;
  // a deterministic "random" so short codes are reproducible
  const random = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  const create = new CreateDraftUseCase(db, clock.now, random);
  const base = { mentions: [], quote: null, inResponseTo: null, reason: "trả lời lời mời", clientLabel: "test-agent" };
  return { db, clock, create, base };
}

test("a draft is stored pending with the agent's text, a 24 h expiry and a 3-character short code; nothing is sent and no attempt is audited", async () => {
  const s = await setup();
  const conv = conversationOf(s.db, FRIEND_A);
  const d = s.create.execute({ ...s.base, conversation: conv, text: "Hẹn 7h nhé", inResponseTo: message(s.db, "8000000000001") });
  assert.equal(d.status, "pending");
  assert.equal(d.text, "Hẹn 7h nhé");
  assert.equal(d.originalText, "Hẹn 7h nhé");
  assert.equal(d.targetLabel, "Nguyễn Văn Đạt");
  assert.equal(d.expiresAt - d.createdAt, 24 * 3_600_000);
  assert.match(d.shortCode, /^[ACDEFHJKMNPRTVWXY3479]{3}$/);
  assert.equal(d.clientLabel, "test-agent");
  assert.equal(d.version, 1);
  assert.equal(count(s.db, "send_attempts"), 0);
  assert.equal(new ListDraftsUseCase(s.db, s.clock.now).countPending(), 1);
});

test("refused: the owner's own Cloud, mentions in a 1-1 chat or missing from the text, a quote or answer from another conversation, an answer to an own message", async () => {
  const s = await setup();
  const friend = conversationOf(s.db, FRIEND_A);
  const group = conversationOf(s.db, GROUP_ID);
  const cloud = { ...friend, id: 999_999, zaloThreadId: OWN_ID, name: "Cloud của tôi" };
  const cases: Array<[string, Parameters<CreateDraftUseCase["execute"]>[0], RegExp]> = [
    ["Cloud", { ...s.base, conversation: cloud, text: "x" }, /Cloud của tôi/],
    ["mention in 1-1", { ...s.base, conversation: friend, text: "@An x", mentions: ["An"] }, /chỉ nhắc tên/],
    ["missing @token", { ...s.base, conversation: group, text: "không tag", mentions: ["Lê Khách"] }, /phải chứa "@Lê Khách"/],
    ["quote elsewhere", { ...s.base, conversation: group, text: "x", quote: message(s.db, "8000000000001") }, /trích dẫn/],
    ["answer elsewhere", { ...s.base, conversation: group, text: "x", inResponseTo: message(s.db, "8000000000001") }, /in_response_to thuộc hội thoại khác/],
    ["answer to own", { ...s.base, conversation: friend, text: "x", inResponseTo: message(s.db, "8000000000002") }, /người khác gửi/],
    ["empty", { ...s.base, conversation: friend, text: "   " }, /trống/],
    // the send's own rules, checked now so the owner is never handed a draft Zalo would refuse (review 2)
    ["@token inside a longer name", { ...s.base, conversation: group, text: "@Lê Khách123 x", mentions: ["Lê Khách"] }, /đứng riêng/],
    ["not a member", { ...s.base, conversation: group, text: "@Ai Đó x", mentions: ["Ai Đó"] }, /không phải thành viên nhóm/],
  ];
  for (const [why, input, re] of cases) assert.throws(() => s.create.execute(input), (e: unknown) => e instanceof DraftRefusedError && re.test(e.message), why);
  assert.equal(count(s.db, "drafts"), 0);
  // a quote without the raw listener / cloud payload (e.g. a phone-sync row) can never be sent: refused now
  const quoted = message(s.db, "8000000000001");
  s.db.prepare("UPDATE messages SET raw_json = '{}' WHERE id = ?").run(quoted.id);
  assert.throws(() => s.create.execute({ ...s.base, conversation: friend, text: "ừ", quote: quoted }), /chỉ trích dẫn được tin nhắn nhận qua listener/);
  // a group draft with a mention whose @token is in the text is fine
  const ok = s.create.execute({ ...s.base, conversation: group, text: "@Lê Khách tối nay 7h nhé", mentions: ["Lê Khách"], inResponseTo: message(s.db, "8000000000103") });
  assert.deepEqual(ok.mentions, ["Lê Khách"]);
  assert.equal(ok.triggerKind, "mention", "the owner was tagged");
});

test("send modes (ADR-0007 §6): a group needs in_response_to; mention_only takes only a tag of the owner (@All does not count); needs_answer drafts without one; Chặn refuses", async () => {
  const s = await setup();
  const friend = conversationOf(s.db, FRIEND_A);
  const group = conversationOf(s.db, GROUP_ID);
  const refusedWith = (input: Parameters<CreateDraftUseCase["execute"]>[0], re: RegExp, why: string): void => {
    assert.throws(() => s.create.execute(input), (e: unknown) => e instanceof DraftRefusedError && re.test(e.message), why);
  };
  // the built-in defaults: 1-1 and groups draft_only, groups mention_only
  assert.equal(s.create.execute({ ...s.base, conversation: friend, text: "ok" }).triggerKind, "direct", "a 1-1 draft needs no anchor");
  refusedWith({ ...s.base, conversation: group, text: "x" }, /cần in_response_to/, "a group draft without an anchor");
  refusedWith({ ...s.base, conversation: group, text: "x", inResponseTo: message(s.db, "8000000000102") }, /chỉ cho agent trả lời tin nhắn có tag chủ tài khoản/, "no tag");
  refusedWith({ ...s.base, conversation: group, text: "x", inResponseTo: message(s.db, "8000000000104") }, /@All không tính/, "@All is not a tag of the owner");
  assert.equal(s.create.execute({ ...s.base, conversation: group, text: "7h", inResponseTo: message(s.db, "8000000000103") }).triggerKind, "mention");
  // an anchor older than 24 h is refused in a group
  s.clock.advance(24 * 3_600_000);
  refusedWith({ ...s.base, conversation: group, text: "x", inResponseTo: message(s.db, "8000000000103") }, /cũ hơn 24 giờ/, "stale anchor");
  s.clock.advance(-24 * 3_600_000);
  // needs_answer: any other person's message anchors a draft
  setPolicy(s.db, group, { groupTrigger: "needs_answer" });
  assert.equal(s.create.execute({ ...s.base, conversation: group, text: "dạ", inResponseTo: message(s.db, "8000000000102") }).triggerKind, "needs_answer");
  // Chặn: no draft at all, 1-1 or group
  setPolicy(s.db, friend, { mode: "blocked" });
  refusedWith({ ...s.base, conversation: friend, text: "x" }, /chế độ Chặn/, "blocked 1-1");
  // Cho phép still allows a draft
  setPolicy(s.db, friend, { mode: "auto_send" });
  assert.equal(s.create.execute({ ...s.base, conversation: friend, text: "ok" }).status, "pending");
  assert.deepEqual(s.db.prepare("SELECT trigger_kind FROM drafts ORDER BY id").all().map((r) => (r as { trigger_kind: string }).trigger_kind), ["direct", "mention", "needs_answer", "direct"]);
});

test("at most 3 pending drafts per conversation and 60 new drafts per hour; an expired draft frees its place and reads as expired", async () => {
  const s = await setup();
  const conv = conversationOf(s.db, FRIEND_A);
  for (let i = 0; i < 3; i++) s.create.execute({ ...s.base, conversation: conv, text: `nháp ${i}` });
  assert.throws(() => s.create.execute({ ...s.base, conversation: conv, text: "thứ tư" }), /đã có 3 nháp đang chờ/);
  // another conversation is not affected
  s.create.execute({ ...s.base, conversation: conversationOf(s.db, FRIEND_B), text: "khác" });
  // 24 h later the three expired: they read as expired before anyone writes it, and their place is free again
  s.clock.advance(24 * 3_600_000);
  const list = new ListDraftsUseCase(s.db, s.clock.now);
  assert.equal(list.countPending(), 0);
  assert.deepEqual(list.execute({ view: "closed", statuses: null, conversationId: null, afterId: null, limit: 10 }).map((v) => v.draft.status), ["expired", "expired", "expired", "expired"]);
  assert.equal(count(s.db, "drafts", "status = 'pending'"), 4, "nothing written by the read");
  s.create.execute({ ...s.base, conversation: conv, text: "mới" });
  assert.equal(count(s.db, "drafts", "status = 'expired' AND decided_via = 'expiry'"), 4, "a write path wrote the expiry down");
  // 60 per hour per account
  for (let i = 0; i < 56; i++) {
    s.db.prepare("UPDATE drafts SET status = 'discarded' WHERE status = 'pending'").run();
    s.create.execute({ ...s.base, conversation: conv, text: `n${i}` });
  }
  s.db.prepare("UPDATE drafts SET status = 'discarded' WHERE status = 'pending'").run();
  assert.equal(count(s.db, "drafts", "created_at > ?", s.clock.now() - 3_600_000), 57);
  s.create.execute({ ...s.base, conversation: conv, text: "thứ 58" });
  s.create.execute({ ...s.base, conversation: conv, text: "thứ 59" });
  s.create.execute({ ...s.base, conversation: conv, text: "thứ 60" });
  assert.throws(() => s.create.execute({ ...s.base, conversation: conversationOf(s.db, FRIEND_B), text: "61" }), /60 nháp trong một giờ/);
  // short codes are unique among open drafts
  const codes = s.db.prepare("SELECT short_code FROM drafts WHERE status = 'pending'").all().map((r) => String((r as { short_code: string }).short_code));
  assert.equal(new Set(codes).size, codes.length);
});

test("edit and discard by version: the agent revises a pending draft, a stale version or a closed draft is a conflict; the owner's discard keeps the note", async () => {
  const s = await setup();
  const group = conversationOf(s.db, GROUP_ID);
  const d = s.create.execute({ ...s.base, conversation: group, text: "@Lê Khách 7h nhé", mentions: ["Lê Khách"], inResponseTo: message(s.db, "8000000000103") });
  const edit = new EditDraftUseCase(s.db, s.clock.now);
  assert.throws(() => edit.execute(d.id, 2, "x"), (e: unknown) => e instanceof DraftConflictError && /version 1, không phải 2/.test(e.message));
  // an edit runs the send's mention rule too: "@Lê Khách" glued to more letters is not the mention any more, so it is dropped
  assert.deepEqual(edit.execute(d.id, 1, "@Lê Khách7 nhé").mentions, []);
  assert.throws(() => edit.execute(d.id, 2, "   "), DraftRefusedError);
  const edited = edit.execute(d.id, 2, "8h nhé");
  assert.equal(edited.version, 3);
  assert.equal(edited.text, "8h nhé");
  assert.equal(edited.originalText, "8h nhé", "the agent's own version");
  assert.deepEqual(edited.mentions, [], "the @token left the text");
  const discard = new DiscardDraftUseCase(s.db, s.clock.now);
  assert.throws(() => discard.execute(d.id, { who: "owner", version: 2, note: null }), DraftConflictError);
  const gone = discard.execute(d.id, { who: "owner", version: 3, note: "không cần" });
  assert.deepEqual([gone.status, gone.discardReason, gone.decidedVia, gone.discardNote], ["discarded", "owner", "owner_ui", "không cần"]);
  assert.throws(() => edit.execute(d.id, 4, "y"), /không còn chờ duyệt/);
  assert.throws(() => discard.execute(d.id, { who: "agent", version: null, note: null }), /không còn chờ duyệt/);
  assert.equal(one<{ version: number }>(s.db, "SELECT version FROM drafts WHERE id = ?", d.id).version, 4);
});

test("an edit runs the send's quote rule: a quoted message that lost its raw payload refuses the edit, the draft unchanged", async () => {
  const s = await setup();
  const friend = conversationOf(s.db, FRIEND_A);
  const quoted = message(s.db, "8000000000001");
  const d = s.create.execute({ ...s.base, conversation: friend, text: "ừ", quote: quoted });
  s.db.prepare("UPDATE messages SET raw_json = '{}' WHERE id = ?").run(quoted.id);
  assert.throws(() => new EditDraftUseCase(s.db, s.clock.now).execute(d.id, 1, "ừ nhé"), (e: unknown) => e instanceof DraftRefusedError && /chỉ trích dẫn được/.test(e.message));
  assert.equal(one<{ version: number }>(s.db, "SELECT version FROM drafts WHERE id = ?", d.id).version, 1);
});

test("the detail shows the messages around the draft's anchor, oldest first, and the newer-message count", async () => {
  const s = await setup();
  const conv = conversationOf(s.db, FRIEND_A);
  const d = s.create.execute({ ...s.base, conversation: conv, text: "ok", inResponseTo: message(s.db, "8000000000001") });
  const detail = new GetDraftUseCase(s.db, s.clock.now).execute(d.id);
  assert.ok(detail);
  const ids = detail.contextMessages.map((m) => m.msgId);
  assert.ok(ids.includes("8000000000001"));
  assert.deepEqual(ids, [...detail.contextMessages].sort((a, b) => a.sentAt - b.sentAt).map((m) => m.msgId), "oldest first");
  assert.equal(detail.view.newerMessageCount, 0);
  assert.equal(new GetDraftUseCase(s.db, s.clock.now).execute(12345), null);
});

test("the messages after the anchor are the ones right after it, not the conversation's newest (review 3)", async () => {
  const s = await setup();
  const conv = conversationOf(s.db, FRIEND_A);
  const anchor = message(s.db, "8000000000001");
  const ingest = new IngestPayloadUseCase(s.db, conv.accountId);
  for (let i = 1; i <= 8; i++) {
    ingest.message(MessageMapper.fromZaloMessage(userMsg(`80000000009${i}0`, { uidFrom: FRIEND_A, content: `sau ${i}`, ts: String(anchor.sentAt + i * 1_000) }), "listen", OWN_ID));
  }
  const d = s.create.execute({ ...s.base, conversation: conv, text: "ok", inResponseTo: anchor });
  const detail = new GetDraftUseCase(s.db, s.clock.now).execute(d.id);
  assert.ok(detail);
  const after = detail.contextMessages.filter((m) => m.sentAt > anchor.sentAt).map((m) => m.contentText);
  assert.deepEqual(after, ["sau 1", "sau 2", "sau 3", "sau 4", "sau 5"]);
});
