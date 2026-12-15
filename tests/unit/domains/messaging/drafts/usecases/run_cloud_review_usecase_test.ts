import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { CreateDraftUseCase } from "../../../../../../src/domains/messaging/drafts/usecases/create_draft_usecase.ts";
import { RunCloudReviewUseCase } from "../../../../../../src/domains/messaging/drafts/index.ts";
import { LinkCloudThreadUseCase } from "../../../../../../src/domains/messaging/drafts/usecases/link_cloud_thread_usecase.ts";
import { SendDraftUseCase } from "../../../../../../src/domains/messaging/drafts/usecases/send_draft_usecase.ts";
import { SendAttemptRepository } from "../../../../../../src/domains/messaging/outbound/index.ts";
import { CloudNoticePostRepository } from "../../../../../../src/domains/messaging/drafts/adapters/cloud_notice_post_repository.ts";
import { DraftRepository } from "../../../../../../src/domains/messaging/drafts/adapters/draft_repository.ts";
import type { Draft } from "../../../../../../src/domains/messaging/drafts/models/draft_model.ts";
import { MessageMapper, MessageRepository, type StoredMessage } from "../../../../../../src/domains/messaging/messages/index.ts";
import { IngestPayloadUseCase } from "../../../../../../src/domains/sync/ingest/index.ts";
import type { ResolvedConfig } from "../../../../../../src/shared/config/app_config.ts";
import type { Logger } from "../../../../../../src/core/logging/logger_adapter.ts";
import type { TQuote } from "zca-js";
import { FRIEND_A, FRIEND_B, GROUP_2, GROUP_ID, groupMsg, OWN_ID, userMsg } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { count, memoryDb, one, tempDir } from "../../../../../support/database_fixture.ts";
import { conversationOf, draftClock, outboundFor } from "../../../../../support/draft_fixture.ts";
import { seedArchive } from "../../../../../support/mcp_fixture.ts";

const TZ = "Asia/Ho_Chi_Minh";
/** "Cloud của tôi": a 1-1 thread with a Zalo-owned account, not the account's own uid (spike S1). */
const CLOUD = "9001000000000000777";
/** A 1-1 thread with nobody else's message in it that is not "Cloud của tôi" (a new chat, or a person who never answered). */
const OTHER_1_1 = "9001000000000000888";
const HINT = (code: string) => `Nháp ${code}: chỉ hiểu "ok" (gửi) hoặc "huỷ" (bỏ), nên chưa làm gì. Muốn sửa thì sửa trên trang Nháp.`;

/** A config.yaml with the Cloud review switch (and send.dry_run) as given (0600, as the app requires). */
function writeConfig(file: string, isEnabled: boolean, isDryRun = false): void {
  fs.writeFileSync(file, `cloud_review:\n  enabled: ${isEnabled}\nsend:\n  dry_run: ${isDryRun}\n`, { mode: 0o600 });
}

/** A logger that keeps its warnings. */
function keepingLogger(): { log: Logger; warnings: string[] } {
  const warnings: string[] = [];
  return { log: { ...LoggerAdapter.silentLogger, warn: (m: string) => { warnings.push(m); } }, warnings };
}

async function setup(send: Partial<ResolvedConfig["send"]> = {}, opts: { isDryRun?: boolean; isLinked?: boolean; pacerWait?: () => Promise<void> } = {}) {
  const db = memoryDb();
  const accountId = await seedArchive(db);
  const clock = draftClock();
  // the archive was stored before any draft was written (seedArchive stores with the wall clock, not this one)
  db.prepare("UPDATE messages SET created_at = ?").run(clock.now() - 3_600_000);
  const { outbound, client } = outboundFor(db, clock.now, send, undefined, undefined, undefined, async () => { await opts.pacerWait?.(); });
  const dir = tempDir("zr-cloud-review-");
  const configFile = path.join(dir.dir, "config.yaml");
  writeConfig(configFile, true);
  const { log, warnings } = keepingLogger();
  /** when the listener's connection became ready (null: down); long ago by default, so its catch-up has landed */
  const ready: { since: number | null } = { since: 0 };
  const review = new RunCloudReviewUseCase(
    { db, accountId, ownUid: OWN_ID, outbound, listenerReadyForMs: () => (ready.since === null ? null : clock.now() - ready.since), log, now: clock.now, timeZone: TZ },
    { configFile, isDryRun: opts.isDryRun ?? false },
  );
  const drafts = new DraftRepository(db, clock.now);
  const ingest = new IngestPayloadUseCase(db, accountId, clock.now);
  let nextOwnerMsg = 8_500_000_000_001;
  /**
   * A draft, as an agent's send_message into a Chỉ nháp conversation leaves it. In a group (mention_only by default) it
   * answers a fresh message that tags the owner, stored a second before.
   */
  const create = (text: string, zaloThreadId = FRIEND_A) => {
    let inResponseTo: StoredMessage | null = null;
    if (zaloThreadId === GROUP_ID || zaloThreadId === GROUP_2) {
      const id = String(nextOwnerMsg++);
      ingest.message(MessageMapper.fromZaloMessage(groupMsg(id, {
        idTo: zaloThreadId, uidFrom: FRIEND_A, content: "@Chủ Tài Khoản anh ơi?", ts: String(clock.now() - 1_000), mentions: [{ uid: OWN_ID, pos: 0, len: 14, type: 0 }],
      }), "listen", OWN_ID));
      inResponseTo = new MessageRepository(db).storedMessagesByMsgId(id)[0] ?? null;
    }
    return new CreateDraftUseCase(db, clock.now).execute({
      conversation: conversationOf(db, zaloThreadId), text, mentions: [], quote: null, inResponseTo, clientLabel: "agent-a",
    });
  };
  /**
   * The owner types in a 1-1 thread (default: "Cloud của tôi") on his phone; the listener stores it. A quote names the
   * quoted message by msgId, by cliMsgId, or both, as Zalo sends them. Returns its msgId.
   */
  const ownerSays = (content: string, quote?: { msgId?: string; cliMsgId?: string; text: string }, o: { source?: "listen" | "phone_sync" | "old_messages"; at?: number; thread?: string } = {}): string => {
    const id = String(nextOwnerMsg++);
    const q: TQuote | undefined = quote
      ? { ownerId: OWN_ID, cliMsgId: Number(quote.cliMsgId ?? 0), globalMsgId: Number(quote.msgId ?? 0), cliMsgType: 1, ts: clock.now(), msg: quote.text, attach: "", fromD: "", ttl: 0 }
      : undefined;
    const msg = userMsg(id, { uidFrom: "0", idTo: o.thread ?? CLOUD, dName: "Chủ Tài Khoản", content, ts: String(o.at ?? clock.now()), quote: q });
    ingest.message(MessageMapper.fromZaloMessage(msg, o.source ?? "listen", OWN_ID));
    return id;
  };
  /** A message from a friend in their chat (sent at `at`, default now), as the listener or its catch-up stores it. */
  const friendSays = (from: string, content: string, o: { at?: number; source?: "listen" | "old_messages" } = {}): void => {
    ingest.message(MessageMapper.fromZaloMessage(userMsg(String(nextOwnerMsg++), { uidFrom: from, idTo: OWN_ID, content, ts: String(o.at ?? clock.now()) }), o.source ?? "listen", OWN_ID));
  };
  /** Texts sent to a thread, in order. */
  const sentTo = (threadId: string): string[] => client.calls.filter((c) => c.method === "sendMessage" && c.args[1] === threadId)
    .map((c) => (c.args[0] as { msg: string }).msg);
  const get = (id: number): Draft => {
    const d = drafts.get(id);
    if (!d) throw new Error(`no draft ${id}`);
    return d;
  };
  /** The link code open now, or null. */
  const linkCode = (): string | null => {
    const r = db.prepare("SELECT link_code FROM cloud_review_state WHERE account_id = ?").get(accountId) as { link_code: string | null } | undefined;
    return r?.link_code ?? null;
  };
  /** The owner confirms on the page that the linked thread is "Cloud của tôi". */
  const confirm = (): void => {
    new LinkCloudThreadUseCase(db, accountId, clock.now, LoggerAdapter.silentLogger).confirm();
  };
  /** The owner links "Cloud của tôi": the first tick opens a code, he types it there, the next tick links, he confirms on the page. */
  const link = async (): Promise<void> => {
    await review.tick();
    const code = linkCode();
    assert.ok(code);
    ownerSays(`Zano ${code}`);
    await review.tick();
    assert.equal(count(db, "cloud_threads", "zalo_thread_id = ?", CLOUD), 1);
    confirm();
  };
  /** Reply "text" to the draft's current notice by quoting it. */
  const reply = (d: Draft, text: string): string => {
    const now = get(d.id);
    return ownerSays(text, { msgId: now.cloudMsgId ?? "", text: sentTo(CLOUD).at(-1) ?? "" });
  };
  if (opts.isLinked ?? true) await link();
  return { db, accountId, clock, ready, client, outbound, review, drafts, ingest, create, ownerSays, friendSays, sentTo, get, linkCode, link, confirm, reply, configFile, warnings, cleanup: dir.cleanup };
}

test("linking: a code opens while nothing is linked; a line typed before it, one Zano-relay sent, one in a chat with others or in the own-uid thread never links; in Cloud it does, and nothing was sent meanwhile", async () => {
  const s = await setup({}, { isLinked: false });
  const d = s.create("Khoảng 7h anh về nhé.");
  await s.review.tick();
  const code = s.linkCode();
  assert.ok(code && /^[0-9A-Z]{4}$/.test(code) && /[0-9]/.test(code));
  assert.equal(s.get(d.id).cloudNoticeStatus, "none", "no notice before Cloud is linked");
  // a line typed before the code existed (stored late), one Zano-relay itself sent (the listener's echo of an agent's
  // send), the line in a friend's chat, in the own-uid thread and from phone sync: none links
  s.ownerSays(`Zano ${code}`, undefined, { thread: OTHER_1_1, at: s.clock.now() - 10 * 60_000 });
  const echoed = s.ownerSays(`Zano ${code}`, undefined, { thread: OTHER_1_1 });
  const attempts = new SendAttemptRepository(s.db, s.clock.now);
  const slot = attempts.reserve({ accountId: s.accountId, action: "send_message", conversationId: null, threadType: "user", zaloThreadId: OTHER_1_1, targetLabel: null, messageId: null, request: {} }, { perMinute: 9, perHour: 9 });
  assert.ok(slot.ok);
  attempts.finish(slot.attemptId, "sent", { resultMsgId: echoed });
  s.ownerSays(`Zano ${code}`, undefined, { thread: FRIEND_A });
  s.ownerSays(`zano ${code.toLowerCase()}`, undefined, { thread: OWN_ID });
  s.ownerSays(`Zano ${code}`, undefined, { source: "phone_sync" });
  await s.review.tick();
  assert.equal(count(s.db, "cloud_threads"), 0);
  assert.ok(s.warnings.some((w) => w.includes("có") && w.includes("tin của người khác")));
  assert.equal(s.linkCode(), code, "the code stays open");
  // the owner types it in "Cloud của tôi" (any case, trailing dot)
  s.ownerSays(`zano ${code.toLowerCase()}.`);
  await s.review.tick();
  assert.deepEqual({ ...one<Record<string, unknown>>(s.db, "SELECT zalo_thread_id FROM cloud_threads WHERE account_id = ?", s.accountId) }, { zalo_thread_id: CLOUD });
  assert.equal(s.linkCode(), null);
  // nothing is posted until the owner confirms on the page that the named thread is "Cloud của tôi"
  await s.review.tick();
  assert.equal(s.get(d.id).cloudNoticeStatus, "none");
  assert.equal(s.sentTo(CLOUD).length, 0);
  s.confirm();
  await s.review.tick();
  assert.equal(s.get(d.id).cloudNoticeStatus, "sent");
  assert.equal(s.sentTo(CLOUD).length, 1);
  assert.equal(s.client.calls.filter((c) => c.method === "sendMessage" && c.args[1] !== CLOUD).length, 0, "nothing ever went anywhere else");
  s.cleanup();
});

test("the line typed in a chat with a person whose messages were never stored links that chat but sends that person nothing; Bỏ nối on the page, then the line in Cloud and a confirmation (QA round 3, blocker)", async () => {
  const s = await setup({}, { isLinked: false });
  const d = s.create("Khoảng 7h anh về nhé.");
  await s.review.tick();
  const code = s.linkCode();
  assert.ok(code);
  s.ownerSays(`Zano ${code}`, undefined, { thread: OTHER_1_1 });
  for (let i = 0; i < 3; i++) {
    await s.review.tick();
    s.clock.advance(3_000);
  }
  const linker = new LinkCloudThreadUseCase(s.db, s.accountId, s.clock.now, LoggerAdapter.silentLogger);
  const state = linker.read();
  assert.ok(state.kind === "linked" && !state.isConfirmed && state.cloud.zaloThreadId === OTHER_1_1);
  // with no stored name the page cannot name that chat: it shows the line typed there, for the owner to look for in Cloud
  assert.equal(state.name, null);
  assert.equal(state.line, `Zano ${code}`);
  assert.equal(s.client.calls.filter((c) => c.method === "sendMessage").length, 0, "nothing sent to that person, or anywhere");
  assert.equal(s.get(d.id).cloudNoticeStatus, "none");
  // the owner sees the name on the card, says it is not Cloud: Bỏ nối; then types the new line in "Cloud của tôi"
  linker.unlink();
  await s.review.tick();
  const again = s.linkCode();
  assert.ok(again && again !== null);
  s.ownerSays(`Zano ${again}`);
  await s.review.tick();
  s.confirm();
  await s.review.tick();
  assert.equal(s.sentTo(CLOUD).length, 1);
  assert.deepEqual(s.sentTo(OTHER_1_1), []);
  s.cleanup();
});

test("a draft gets one notice in Cloud; \"ok\" quoting it sends at once as origin owner_zalo with sending OFF, then a confirmation", async () => {
  const s = await setup();
  const d = s.create("Khoảng 7h anh về nhé.");
  await s.review.tick();
  const cloud = s.sentTo(CLOUD);
  assert.equal(cloud.length, 1);
  assert.equal(cloud[0], `Nháp ${d.shortCode} · Chat với "Nguyễn Văn Đạt"\n——\n│ Khoảng 7h anh về nhé.\n——\n`
    + "Trả lời tin này: \"ok\" để gửi · \"huỷ\" để bỏ. Muốn sửa thì sửa trên trang Nháp.");
  const noticed = s.get(d.id);
  assert.equal(noticed.cloudNoticeStatus, "sent");
  assert.ok(noticed.cloudMsgId !== null && noticed.cloudNoticeAt !== null);
  // bookkeeping does not move the version the page holds
  assert.equal(noticed.version, d.version);
  assert.deepEqual({ ...one<Record<string, unknown>>(s.db, "SELECT origin, draft_id, status FROM send_attempts WHERE zalo_thread_id = ?", CLOUD) }, { origin: "system", draft_id: d.id, status: "sent" });
  await s.review.tick();
  assert.equal(s.sentTo(CLOUD).length, 1, "the next tick posts nothing new");

  s.clock.advance(30_000);
  const replyId = s.reply(d, "OK");
  await s.review.tick();
  assert.deepEqual(s.sentTo(FRIEND_A), ["Khoảng 7h anh về nhé."]);
  const sent = s.get(d.id);
  assert.deepEqual([sent.status, sent.decidedVia, sent.cloudReplyMsgId], ["sent", "owner_zalo", replyId]);
  assert.deepEqual({ ...one<Record<string, unknown>>(s.db, "SELECT origin, status FROM send_attempts WHERE id = ?", sent.sendAttemptId ?? 0) }, { origin: "owner_zalo", status: "sent" });
  assert.equal(s.sentTo(CLOUD).at(-1), `Nháp ${d.shortCode}: đã gửi tới "Nguyễn Văn Đạt".`);
  // a second "ok" to the same notice: already handled
  s.ownerSays("ok", { msgId: sent.cloudMsgId ?? "", text: cloud[0] ?? "" });
  await s.review.tick();
  assert.match(s.sentTo(CLOUD).at(-1) ?? "", new RegExp(`^Nháp ${d.shortCode}: đã gửi lúc \\d\\d:\\d\\d\\.$`));
  assert.equal(s.sentTo(FRIEND_A).length, 1);
  s.cleanup();
});

test("\"huỷ\", \"huy\", \"Bỏ.\" and \"bo\" discard (owner_zalo); nothing reaches the chat", async () => {
  const s = await setup();
  const made = [s.create("một", FRIEND_A), s.create("hai", FRIEND_B), s.create("ba", GROUP_ID), s.create("bốn", GROUP_2)];
  await s.review.tick();
  const words = ["huỷ", "HUY", "Bỏ.", "bo"];
  made.forEach((d, i) => s.ownerSays(words[i] ?? "", { msgId: s.get(d.id).cloudMsgId ?? "", text: "" }));
  await s.review.tick();
  for (const d of made) {
    const now = s.get(d.id);
    assert.deepEqual([now.status, now.decidedVia, now.discardReason], ["discarded", "owner_zalo", "owner"]);
  }
  assert.ok(made.every((d) => s.sentTo(CLOUD).includes(`Nháp ${d.shortCode}: đã bỏ.`)));
  assert.equal(count(s.db, "send_attempts", "origin = 'owner_zalo'"), 0);
  s.cleanup();
});

test("any other reply sends nothing and gets one hint: near-miss words, a sentence, a new text", async () => {
  const s = await setup();
  const d = s.create("Khoảng 7h anh về nhé.");
  await s.review.tick();
  for (const text of ["oke", "gửi đi", "ok gửi", "8h anh mới về", "k"]) {
    s.reply(d, text);
    await s.review.tick();
    assert.equal(s.sentTo(CLOUD).at(-1), HINT(d.shortCode), text);
  }
  assert.equal(s.get(d.id).status, "pending");
  assert.deepEqual(s.sentTo(FRIEND_A), []);
  s.cleanup();
});

test("a command typed without a quote gets the \"reply to the notice\" hint while a notice is recent; other notes are left alone", async () => {
  const s = await setup();
  s.ownerSays("ok");
  await s.review.tick();
  assert.deepEqual(s.sentTo(CLOUD), [], "no notice yet: silence");
  const d = s.create("Ok anh");
  await s.review.tick();
  s.ownerSays("ghi chú: mua sữa");
  s.ownerSays("Ok");
  await s.review.tick();
  assert.deepEqual(s.sentTo(CLOUD).slice(1), ["Zano-relay: để duyệt, giữ tin nháp, chọn Trả lời rồi viết \"ok\" để gửi hoặc \"huỷ\" để bỏ."]);
  assert.equal(s.get(d.id).status, "pending");
  // a quote of his own note is a note too
  const note = s.ownerSays("số tài khoản 123");
  s.ownerSays("ok", { msgId: note, text: "số tài khoản 123" });
  await s.review.tick();
  assert.equal(s.sentTo(CLOUD).length, 2);
  s.cleanup();
});

test("a quote that names the notice by cliMsgId only (the listener's copy carries it) is matched through the archive", async () => {
  const s = await setup();
  const d = s.create("Ok anh");
  await s.review.tick();
  const notice = s.get(d.id);
  // the listener's copy of the notice: same msgId, now with its cliMsgId
  const copy = userMsg(notice.cloudMsgId ?? "", { uidFrom: "0", idTo: CLOUD, cliMsgId: "1797042128315", content: s.sentTo(CLOUD)[0] ?? "", ts: String(s.clock.now()) });
  s.ingest.message(MessageMapper.fromZaloMessage(copy, "listen", OWN_ID));
  s.ownerSays("ok", { cliMsgId: "1797042128315", text: s.sentTo(CLOUD)[0] ?? "" });
  await s.review.tick();
  assert.equal(s.get(d.id).status, "sent");
  assert.deepEqual(s.sentTo(FRIEND_A), ["Ok anh"]);
  s.cleanup();
});

test("\"ok\" to a superseded notice (the notice came again since) sends nothing and gets the current notice again", async () => {
  const s = await setup();
  const d = s.create("Khoảng 7h");
  await s.review.tick();
  const first = s.get(d.id);
  const firstText = s.sentTo(CLOUD)[0] ?? "";
  // a message from the other side, then "ok": the notice comes again, with that message
  s.clock.advance(60_000);
  s.friendSays(FRIEND_A, "anh về chưa?");
  s.clock.advance(5_000);
  s.reply(d, "ok");
  await s.review.tick();
  const second = s.get(d.id);
  assert.notEqual(second.cloudMsgId, first.cloudMsgId);
  // he answers the first notice again: nothing is sent, the current notice comes once more
  s.clock.advance(5_000);
  s.ownerSays("ok", { msgId: first.cloudMsgId ?? "", text: firstText });
  await s.review.tick();
  assert.deepEqual(s.sentTo(FRIEND_A), []);
  assert.equal(s.get(d.id).status, "pending");
  assert.equal(s.sentTo(CLOUD).filter((p) => p.startsWith(`Nháp ${d.shortCode} · `)).length, 3);
  s.reply(d, "ok");
  await s.review.tick();
  assert.deepEqual(s.sentTo(FRIEND_A), ["Khoảng 7h"]);
  s.cleanup();
});

test("an edited send from the page that is refused puts the draft back with new text: \"ok\" to the old notice sends nothing and a new notice shows the new text (review I1)", async () => {
  const s = await setup({ perMinute: 1 });
  const other = s.create("Chào chị", FRIEND_B);
  const d = s.create("Khoảng 7h");
  await s.review.tick();
  const oldNotice = s.get(d.id);
  const oldText = s.sentTo(CLOUD).find((p) => p.startsWith(`Nháp ${d.shortCode} · `)) ?? "";
  // the page sends another draft (the one send a minute), then the edited one, which the limit refuses
  const page = new SendDraftUseCase(s.db, s.outbound, s.clock.now);
  assert.equal((await page.execute({ id: other.id, version: s.get(other.id).version, text: "Chào chị", confirmStale: false })).status, "sent");
  const refused = await page.execute({ id: d.id, version: oldNotice.version, text: "Mai anh về", confirmStale: false });
  assert.equal(refused.status, "refused");
  assert.deepEqual([s.get(d.id).status, s.get(d.id).text, s.get(d.id).cloudMsgId], ["pending", "Mai anh về", null]);
  // "ok" to the old notice: nothing is sent; the notice comes again with the new text
  s.clock.advance(61_000);
  s.ownerSays("ok", { msgId: oldNotice.cloudMsgId ?? "", text: oldText });
  await s.review.tick();
  assert.deepEqual(s.sentTo(FRIEND_A), []);
  const current = s.sentTo(CLOUD).filter((p) => p.startsWith(`Nháp ${d.shortCode} · `));
  assert.match(current.at(-1) ?? "", /\n│ Mai anh về\n/);
  s.reply(d, "ok");
  await s.review.tick();
  assert.deepEqual(s.sentTo(FRIEND_A), ["Mai anh về"]);
  s.cleanup();
});

test("a message stored while the notice waits to go out: the notice does not show it, so \"ok\" sends nothing and the notice comes again (review I2)", async () => {
  const s = await setup();
  const d = s.create("Khoảng 7h anh về nhé.");
  // the friend's message lands between the notice being written and Zalo taking it (the pacer, a slow network)
  const send = s.client.sendMessage.bind(s.client);
  let isOnce = true;
  s.client.sendMessage = async (...args: Parameters<typeof send>) => {
    if (isOnce && args[1] === CLOUD) {
      isOnce = false;
      s.friendSays(FRIEND_A, "Thôi anh khỏi về");
    }
    return send(...args);
  };
  await s.review.tick();
  const first = s.sentTo(CLOUD)[0] ?? "";
  assert.doesNotMatch(first, /Lưu ý/);
  s.clock.advance(5_000);
  s.reply(d, "ok");
  await s.review.tick();
  assert.deepEqual(s.sentTo(FRIEND_A), []);
  assert.match(s.sentTo(CLOUD).at(-1) ?? "", /\nLưu ý: có 1 tin mới sau khi agent viết nháp.*» Thôi anh khỏi về\n/);
  s.cleanup();
});

test("a message caught up before the first notice whose time is before the draft: the first notice shows it (review round 4, I1)", async () => {
  const s = await setup();
  const d = s.create("Khoảng 7h anh về nhé.");
  s.clock.advance(5_000);
  s.friendSays(FRIEND_A, "Đừng gửi gì nhé", { at: d.createdAt - 60_000, source: "old_messages" });
  await s.review.tick();
  assert.match(s.sentTo(CLOUD).at(-1) ?? "", /\nLưu ý: có 1 tin mới sau khi agent viết nháp, mới nhất \(\d\d:\d\d\): » Đừng gửi gì nhé\n/);
  // old history a sync stores later is not "new" (review round 5, N6)
  const d2 = s.create("Dạ em gửi ạ.", FRIEND_B);
  s.ingest.message(MessageMapper.fromZaloMessage(userMsg("8600000000077", { uidFrom: FRIEND_B, idTo: OWN_ID, content: "tin tuần trước", ts: String(d2.createdAt - 7 * 86_400_000) }), "cloud_history", OWN_ID));
  await s.review.tick();
  assert.doesNotMatch(s.sentTo(CLOUD).find((t) => t.startsWith(`Nháp ${d2.shortCode} · `)) ?? "missing", /Lưu ý/);
  s.cleanup();
});

test("two drafts for one question: once one is sent, \"ok\" to the other sends nothing and its notice comes again saying a message already went out (review round 4, I2)", async () => {
  const s = await setup();
  const d1 = s.create("Khoảng 7h anh về nhé.");
  const d2 = s.create("Khoảng 7h anh về nhé!");
  await s.review.tick();
  s.clock.advance(5_000);
  s.reply(d2, "ok");
  await s.review.tick();
  assert.deepEqual(s.sentTo(FRIEND_A), ["Khoảng 7h anh về nhé!"]);
  // the listener stores the sent message (Zalo echoes it, with the msgId the send got)
  const sentId = one<{ result_msg_id: string }>(s.db, "SELECT result_msg_id FROM send_attempts WHERE draft_id = ? AND status = 'sent'", d2.id).result_msg_id;
  s.ingest.message(MessageMapper.fromZaloMessage(userMsg(sentId, { uidFrom: "0", idTo: FRIEND_A, content: "Khoảng 7h anh về nhé!", ts: String(s.clock.now()) }), "listen", OWN_ID));
  s.clock.advance(30_000);
  s.reply(d1, "ok");
  await s.review.tick();
  assert.deepEqual(s.sentTo(FRIEND_A), ["Khoảng 7h anh về nhé!"], "not sent twice");
  assert.match(s.sentTo(CLOUD).at(-1) ?? "", new RegExp(`^Nháp ${d1.shortCode} · [^]*\nLưu ý: đã có 1 tin gửi đi từ tài khoản này sau khi agent viết nháp, mới nhất \\(\\d\\d:\\d\\d\\): » Khoảng 7h anh về nhé!\n`));
  s.cleanup();
});

test("a send from the page whose time Zalo set before the draft (Zalo's clock behind this Mac's) still shows in the first notice (review 0.1.1, N4)", async () => {
  const s = await setup();
  const d1 = s.create("Khoảng 7h anh về nhé.");
  const d2 = s.create("Khoảng 7h anh về nhé!");
  const page = new SendDraftUseCase(s.db, s.outbound, s.clock.now);
  assert.equal((await page.execute({ id: d2.id, version: s.get(d2.id).version, text: "Khoảng 7h anh về nhé!", confirmStale: false })).status, "sent");
  // the listener's echo gives the sent row Zalo's time, a minute before the draft was written
  s.db.prepare("UPDATE messages SET sent_at = ? WHERE source = 'sent' AND content_text = ?").run(d1.createdAt - 60_000, "Khoảng 7h anh về nhé!");
  await s.review.tick();
  assert.match(s.sentTo(CLOUD).find((p) => p.startsWith(`Nháp ${d1.shortCode} · `)) ?? "missing", /\nLưu ý: đã có 1 tin gửi đi từ tài khoản này/);
  s.cleanup();
});

test("Bỏ nối while a notice waits to go out: the draft keeps no notice and gets one in the thread linked next (review round 4, N3)", async () => {
  const s = await setup();
  const d = s.create("Khoảng 7h anh về nhé.");
  const send = s.client.sendMessage.bind(s.client);
  let isOnce = true;
  s.client.sendMessage = async (...args: Parameters<typeof send>) => {
    if (isOnce && args[1] === CLOUD) {
      isOnce = false;
      new LinkCloudThreadUseCase(s.db, s.accountId, s.clock.now, LoggerAdapter.silentLogger).unlink();
    }
    return send(...args);
  };
  await s.review.tick();
  assert.equal(s.get(d.id).cloudNoticeStatus, "none");
  assert.equal(s.get(d.id).cloudMsgId, null);
  s.cleanup();
});

test("someone else writing in the linked thread stops every post there; Bỏ nối forgets the link and the notices, and a new code opens (review I3)", async () => {
  const s = await setup();
  const d = s.create("Khoảng 7h");
  await s.review.tick();
  assert.equal(s.get(d.id).cloudNoticeStatus, "sent");
  // a message from someone other than the account in the linked thread: it may not be Cloud
  s.ingest.message(MessageMapper.fromZaloMessage(userMsg("8600000000001", { uidFrom: CLOUD, idTo: OWN_ID, content: "chào bạn", ts: String(s.clock.now()) }), "listen", OWN_ID));
  const later = s.create("Hẹn mai", FRIEND_B);
  const posts = s.sentTo(CLOUD).length;
  await s.review.tick();
  await s.review.tick();
  assert.equal(s.sentTo(CLOUD).length, posts, "nothing posted");
  assert.equal(s.get(later.id).cloudNoticeStatus, "none");
  assert.equal(s.warnings.filter((w) => w.includes("Có người khác nhắn")).length, 1, "warned once");
  const link = new LinkCloudThreadUseCase(s.db, s.accountId, s.clock.now, LoggerAdapter.silentLogger);
  const state = link.read();
  assert.ok(state.kind === "linked" && state.foreignCount === 1);
  // the owner undoes the link on the page
  assert.equal(link.unlink().kind, "none");
  assert.equal(count(s.db, "cloud_threads"), 0);
  assert.deepEqual([s.get(d.id).cloudNoticeStatus, s.get(d.id).cloudMsgId], ["none", null]);
  await s.review.tick();
  assert.ok(s.linkCode(), "a new code is open");
  assert.equal(s.sentTo(CLOUD).length, posts);
  s.cleanup();
});

test("a message from the other side after the notice: \"ok\" sends nothing and the notice comes again with it; \"ok\" to that one sends", async () => {
  const s = await setup();
  const d = s.create("Khoảng 7h anh về nhé.");
  await s.review.tick();
  s.clock.advance(60_000);
  s.friendSays(FRIEND_A, "Thôi anh khỏi về, em đi rồi");
  s.clock.advance(5_000);
  s.reply(d, "ok");
  await s.review.tick();
  assert.deepEqual(s.sentTo(FRIEND_A), []);
  const again = s.sentTo(CLOUD).at(-1) ?? "";
  assert.match(again, new RegExp(`^Nháp ${d.shortCode} · `));
  assert.match(again, /\nLưu ý: có 1 tin mới sau khi agent viết nháp, mới nhất \(\d\d:\d\d\): » Thôi anh khỏi về, em đi rồi\n/);
  // a message in another chat does not count
  s.friendSays(FRIEND_B, "chào anh");
  s.reply(d, "ok");
  await s.review.tick();
  assert.deepEqual(s.sentTo(FRIEND_A), ["Khoảng 7h anh về nhé."]);
  s.cleanup();
});

test("a message caught up after the notice whose time is before the draft (the listener was down): \"ok\" sends nothing, and the notice comes again with it (review round 3, I1)", async () => {
  const s = await setup();
  const d = s.create("Khoảng 7h anh về nhé.");
  const createdAt = s.clock.now();
  await s.review.tick();
  s.clock.advance(5_000);
  s.friendSays(FRIEND_A, "Đừng gửi gì nhé", { at: createdAt - 10_000, source: "old_messages" });
  s.reply(d, "ok");
  await s.review.tick();
  assert.deepEqual(s.sentTo(FRIEND_A), []);
  assert.match(s.sentTo(CLOUD).at(-1) ?? "", /\nLưu ý: có 1 tin mới sau khi agent viết nháp, mới nhất \(\d\d:\d\d\): » Đừng gửi gì nhé\n/);
  s.reply(d, "ok");
  await s.review.tick();
  assert.deepEqual(s.sentTo(FRIEND_A), ["Khoảng 7h anh về nhé."]);
  s.cleanup();
});

test("replies wait while the listener is down and until its catch-up had 20 s to land; an \"ok\" read then sees the conversation's caught-up message (review round 3, I2)", async () => {
  const s = await setup();
  const d = s.create("Khoảng 7h anh về nhé.");
  await s.review.tick();
  const posts = s.sentTo(CLOUD).length;
  // the websocket drops; the owner answers "ok" meanwhile, and it comes first, with the 1-1 catch-up batch
  s.ready.since = null;
  s.clock.advance(5_000);
  s.reply(d, "ok");
  await s.review.tick();
  s.ready.since = s.clock.now();
  s.clock.advance(3_000);
  await s.review.tick();
  assert.equal(s.get(d.id).status, "pending", "not read before the catch-up had time to land");
  assert.equal(s.sentTo(CLOUD).length, posts, "nothing posted meanwhile");
  // the batch with the conversation lands; once 20 s passed the "ok" is read and does not send past it
  s.friendSays(FRIEND_A, "khoan đã anh", { at: s.clock.now() - 6_000, source: "old_messages" });
  s.clock.advance(17_000);
  await s.review.tick();
  assert.deepEqual(s.sentTo(FRIEND_A), []);
  assert.match(s.sentTo(CLOUD).at(-1) ?? "", /» khoan đã anh\n/);
  s.reply(d, "ok");
  s.clock.advance(3_000);
  await s.review.tick();
  assert.deepEqual(s.sentTo(FRIEND_A), ["Khoảng 7h anh về nhé."]);
  s.cleanup();
});

test("an \"ok\" that reaches the archive late (the daemon was down) sends nothing and says so", async () => {
  const s = await setup();
  const d = s.create("Ok anh");
  await s.review.tick();
  const typedAt = s.clock.now();
  s.clock.advance(3 * 60_000);
  s.ownerSays("ok", { msgId: s.get(d.id).cloudMsgId ?? "", text: "" }, { at: typedAt, source: "old_messages" });
  await s.review.tick();
  assert.equal(s.get(d.id).status, "pending");
  assert.equal(s.sentTo(CLOUD).at(-1), `Nháp ${d.shortCode}: tin "ok" của anh tới muộn nên chưa gửi. Trả lời "ok" lần nữa nếu vẫn muốn gửi.`);
  assert.deepEqual(s.sentTo(FRIEND_A), []);
  s.cleanup();
});

test("an \"ok\" the listener stored but that was read more than 2 minutes later (the daemon was down) sends nothing (review 0.1.1, N7)", async () => {
  const s = await setup();
  const d = s.create("Ok anh");
  await s.review.tick();
  s.ownerSays("ok", { msgId: s.get(d.id).cloudMsgId ?? "", text: "" }, { source: "listen" });
  s.clock.advance(3 * 60_000);
  await s.review.tick();
  assert.equal(s.get(d.id).status, "pending");
  assert.match(s.sentTo(CLOUD).at(-1) ?? "", /tới muộn nên chưa gửi/);
  assert.deepEqual(s.sentTo(FRIEND_A), []);
  s.cleanup();
});

test("a notice or digest refused because Bỏ nối came while it waited its turn is not counted and leaves its drafts without a notice (review 0.1.1, N1, N12)", async () => {
  let unlinkNext = false;
  let s: Awaited<ReturnType<typeof setup>> | null = null;
  s = await setup({}, { pacerWait: async () => {
    if (!unlinkNext || !s) return;
    unlinkNext = false;
    new LinkCloudThreadUseCase(s.db, s.accountId, s.clock.now, LoggerAdapter.silentLogger).unlink();
  } });
  const d = s.create("Khoảng 7h");
  unlinkNext = true;
  await s.review.tick();
  assert.equal(s.sentTo(CLOUD).length, 0);
  assert.equal(s.get(d.id).cloudNoticeStatus, "none");
  assert.equal(count(s.db, "cloud_notice_posts"), 0);
  s.cleanup();
  // the same for a digest: 5 notices in the last 10 minutes put the next draft in one
  let t: Awaited<ReturnType<typeof setup>> | null = null;
  t = await setup({}, { pacerWait: async () => {
    if (!unlinkNext || !t) return;
    unlinkNext = false;
    new LinkCloudThreadUseCase(t.db, t.accountId, t.clock.now, LoggerAdapter.silentLogger).unlink();
  } });
  for (let i = 0; i < 5; i++) new CloudNoticePostRepository(t.db).record(t.accountId, "notice", t.clock.now() - 60_000);
  const g = t.create("Hẹn mai", FRIEND_B);
  unlinkNext = true;
  await t.review.tick();
  assert.equal(t.sentTo(CLOUD).length, 0);
  assert.equal(t.get(g.id).cloudNoticeStatus, "none", "not failed: it goes to the thread linked next without the 10-minute retry wait");
  assert.equal(count(t.db, "cloud_notice_posts", "kind = 'digest'"), 0);
  t.cleanup();
});

test("a live \"ok\" is never late because of the clocks: Zalo's time 5 minutes behind this Mac's still sends (review round 5, N3)", async () => {
  const s = await setup();
  const d = s.create("Ok anh");
  await s.review.tick();
  s.clock.advance(5_000);
  s.ownerSays("ok", { msgId: s.get(d.id).cloudMsgId ?? "", text: "" }, { at: s.clock.now() - 5 * 60_000 });
  await s.review.tick();
  assert.deepEqual(s.sentTo(FRIEND_A), ["Ok anh"]);
  s.cleanup();
});

test("quoting one of Zano-relay's answers: an open draft gets its current notice again, a closed one says how it closed", async () => {
  const s = await setup();
  const d = s.create("Ok anh");
  const gone = s.create("Chào chị", FRIEND_B);
  await s.review.tick();
  s.reply(d, "gì vậy");
  s.ownerSays("bỏ", { msgId: s.get(gone.id).cloudMsgId ?? "", text: "" });
  await s.review.tick();
  const hint = s.sentTo(CLOUD).find((p) => p === HINT(d.shortCode));
  assert.ok(hint);
  const hintRow = one<{ msg_id: string }>(s.db, "SELECT msg_id FROM messages WHERE content_text = ?", hint);
  const goneRow = one<{ msg_id: string }>(s.db, "SELECT msg_id FROM messages WHERE content_text = ?", `Nháp ${gone.shortCode}: đã bỏ.`);
  s.ownerSays("ok", { msgId: hintRow.msg_id, text: hint });
  s.ownerSays("ok", { msgId: goneRow.msg_id, text: "" });
  await s.review.tick();
  const posts = s.sentTo(CLOUD);
  assert.match(posts.at(-2) ?? "", new RegExp(`^Nháp ${d.shortCode} · `));
  assert.match(posts.at(-1) ?? "", new RegExp(`^Nháp ${gone.shortCode}: đã bỏ lúc \\d\\d:\\d\\d\\.$`));
  assert.deepEqual(s.sentTo(FRIEND_A), []);
  s.cleanup();
});

test("Zano-relay's own posts and history stored late are never read as replies", async () => {
  const s = await setup();
  const d = s.create("Ok anh");
  await s.review.tick();
  const notice = s.get(d.id);
  // the listener's copy of the notice (same msgId) and a copy of a post whose answer from Zalo never came (unknown msgId)
  s.ingest.message(MessageMapper.fromZaloMessage(userMsg(notice.cloudMsgId ?? "", { uidFrom: "0", idTo: CLOUD, content: s.sentTo(CLOUD)[0] ?? "", ts: String(s.clock.now()) }), "listen", OWN_ID));
  s.ownerSays(`Nháp ${d.shortCode}: đã gửi tới "Nguyễn Văn Đạt".`);
  s.ownerSays("Zano-relay: 3 nháp mới.");
  // phone-sync history
  s.ownerSays("ok", { msgId: notice.cloudMsgId ?? "", text: "" }, { source: "phone_sync" });
  await s.review.tick();
  assert.equal(s.get(d.id).status, "pending");
  assert.equal(s.sentTo(CLOUD).length, 1);
  s.cleanup();
});

test("above 5 notices in 10 minutes one digest names them all; it only informs: a reply to it gets the digest hint", async () => {
  const s = await setup();
  const made = [s.create("a1", FRIEND_A), s.create("a2", FRIEND_A), s.create("a3", FRIEND_A), s.create("b1", FRIEND_B), s.create("b2", FRIEND_B), s.create("b3", FRIEND_B)];
  await s.review.tick();
  const cloud = s.sentTo(CLOUD);
  assert.equal(cloud.length, 1);
  assert.match(cloud[0] ?? "", /^Zano-relay: 6 nháp mới\. Mở trang cấu hình Zano-relay trên máy tính để xem và duyệt:/);
  for (const d of made) assert.match(cloud[0] ?? "", new RegExp(`^${d.shortCode} · `, "m"));
  assert.ok(made.every((d) => s.get(d.id).cloudNoticeStatus === "digest"));
  s.clock.advance(5_000);
  s.ownerSays("ok", { msgId: s.get(made[0]?.id ?? 0).cloudMsgId ?? "", text: cloud[0] ?? "" });
  await s.review.tick();
  assert.equal(s.sentTo(CLOUD).at(-1), "Zano-relay: tin gom chỉ để báo, không duyệt được. Mở trang Nháp để duyệt.");
  assert.ok(made.every((d) => s.get(d.id).status === "pending"));
  // five more within 10 minutes of the digest (its answer does not count, the digest does): over the cap again, and a
  // digest went out less than 10 minutes ago: they wait
  const late = [s.create("c1", GROUP_ID), s.create("c2", GROUP_ID), s.create("c3", GROUP_ID), s.create("d1", GROUP_2), s.create("d2", GROUP_2)];
  s.clock.advance(60_000);
  await s.review.tick();
  assert.ok(late.every((d) => s.get(d.id).cloudNoticeStatus === "none"));
  // ten minutes on, the window is clear: each gets a notice of its own
  s.clock.advance(10 * 60_000);
  await s.review.tick();
  assert.ok(late.every((d) => s.get(d.id).cloudNoticeStatus === "sent"));
  s.cleanup();
});

test("the cap counts every notice that went out, also one posted again for the same draft: after 5 in 10 minutes a new draft goes in a digest", async () => {
  const s = await setup();
  const d1 = s.create("Khoảng 7h anh về nhé.");
  await s.review.tick();
  // the conversation moves on four times; each "ok" posts d1's notice again (5 notices of one draft)
  for (let i = 0; i < 4; i++) {
    s.clock.advance(30_000);
    s.friendSays(FRIEND_A, `tin ${i}`);
    s.reply(d1, "ok");
    await s.review.tick();
  }
  assert.equal(s.sentTo(CLOUD).filter((t) => t.startsWith(`Nháp ${d1.shortCode} · `)).length, 5);
  const d2 = s.create("Dạ em gửi ạ.", FRIEND_B);
  await s.review.tick();
  assert.equal(s.get(d2.id).cloudNoticeStatus, "digest");
  assert.match(s.sentTo(CLOUD).at(-1) ?? "", /^Zano-relay: 1 nháp mới\./);
  s.cleanup();
});

test("a notice Zalo did not take is marked failed and tried again after 10 minutes", async () => {
  const s = await setup();
  s.client.failures.sendMessage = [new Error("mạng chập chờn")];
  const d = s.create("Ok anh");
  await s.review.tick();
  assert.equal(s.get(d.id).cloudNoticeStatus, "failed");
  s.clock.advance(5 * 60_000);
  await s.review.tick();
  assert.equal(s.get(d.id).cloudNoticeStatus, "failed");
  s.clock.advance(5 * 60_000);
  await s.review.tick();
  assert.equal(s.get(d.id).cloudNoticeStatus, "sent");
  s.cleanup();
});

test("the owner answered the conversation himself: its pending drafts close (owner_replied), with no post; a draft sent from Cloud does not count", async () => {
  const s = await setup();
  const d = s.create("Ok anh", FRIEND_A);
  const other = s.create("Chào chị", FRIEND_B);
  await s.review.tick();
  const posts = s.sentTo(CLOUD).length;
  s.clock.advance(5_000);
  s.ownerSays("Dạ em đây", undefined, { thread: FRIEND_B });
  await s.review.tick();
  assert.equal(s.get(other.id).status, "pending", "counted only once it is 10 s old");
  s.clock.advance(10_000);
  await s.review.tick();
  const closed = s.get(other.id);
  assert.deepEqual([closed.status, closed.discardReason, closed.decidedVia], ["discarded", "owner_replied", "auto"]);
  assert.equal(s.get(d.id).status, "pending");
  assert.equal(s.sentTo(CLOUD).length, posts, "no Cloud post");

  const second = s.create("Hẹn mai", FRIEND_A);
  await s.review.tick();
  s.clock.advance(5_000);
  s.reply(second, "ok");
  await s.review.tick();
  assert.equal(s.get(second.id).status, "sent");
  s.clock.advance(60_000);
  await s.review.tick();
  assert.equal(s.get(d.id).status, "pending");
  s.cleanup();
});

test("switch off: nothing is posted or read, and replies typed meanwhile are never replayed", async () => {
  const s = await setup();
  const d = s.create("Ok anh");
  await s.review.tick();
  writeConfig(s.configFile, false);
  const late = s.create("Thêm", FRIEND_B);
  s.reply(d, "ok");
  await s.review.tick();
  assert.equal(s.get(late.id).cloudNoticeStatus, "none");
  writeConfig(s.configFile, true);
  await s.review.tick();
  assert.equal(s.get(d.id).status, "pending", "the reply typed while off is not acted on");
  assert.equal(s.get(late.id).cloudNoticeStatus, "sent");
  assert.deepEqual(s.sentTo(FRIEND_A), []);
  s.cleanup();
});

test("send.dry_run pauses notices and replies, as the daemon started or as config.yaml says now, while linking still works; an unreadable config.yaml counts as off", async () => {
  const s = await setup({}, { isDryRun: true, isLinked: false });
  s.create("Ok anh");
  await s.review.tick();
  const code = s.linkCode();
  assert.ok(code, "a link code still opens while send.dry_run is true");
  s.ownerSays(`Zano ${code}`);
  await s.review.tick();
  assert.equal(count(s.db, "cloud_threads", "zalo_thread_id = ?", CLOUD), 1, "linking still succeeds without sending");
  assert.equal(s.sentTo(CLOUD).length, 0);
  s.confirm();
  await s.review.tick();
  assert.deepEqual(s.sentTo(CLOUD), [], "still paused: no notice posted after confirm while dry_run is true");
  // an "ok" typed while paused on dry_run is skipped and never replayed later
  const d = s.create("Hẹn 7h");
  const fakeMsgId = "8500000000999";
  s.ownerSays("ok", { msgId: fakeMsgId, text: `Nháp ${d.shortCode}` });
  await s.review.tick();
  assert.equal(s.get(d.id).status, "pending");

  const t = await setup();
  writeConfig(t.configFile, true, true);
  t.create("Ok anh");
  await t.review.tick();
  assert.deepEqual(t.sentTo(CLOUD), []);
  writeConfig(t.configFile, true, false);
  fs.chmodSync(t.configFile, 0o644);
  await t.review.tick();
  assert.deepEqual(t.sentTo(CLOUD), []);
  // unreadable config on an unlinked account counts as off (no link code opened)
  const u = await setup({}, { isDryRun: false, isLinked: false });
  fs.chmodSync(u.configFile, 0o644);
  await u.review.tick();
  assert.equal(u.linkCode(), null, "unreadable config fails closed: no link code");
  s.cleanup();
  t.cleanup();
  u.cleanup();
});

test("live scenario: omitted send.dry_run (defaults to true), >200 own 1-1 messages backlog, >24h gap and toggle off/on still links on one tick without sending", async () => {
  const s = await setup({}, { isDryRun: true, isLinked: false });
  const LIVE_CLOUD = "5148847111420578330";
  // config.yaml written by UI switches only: send.dry_run omitted (defaults to true)
  fs.writeFileSync(s.configFile, "cloud_review:\n  enabled: true\nsend:\n  enabled: true\n", { mode: 0o600 });
  await s.review.tick();
  const code = s.linkCode();
  assert.ok(code);
  // 250 own 1-1 messages in another thread after the cursor (exceeds BATCH = 200)
  for (let i = 0; i < 250; i++) s.ownerSays(`ghi chú ${i}`, undefined, { thread: OTHER_1_1 });
  // > 24 hours later (86,438,756 ms), toggle cloud_review off and back on
  s.clock.advance(86_438_756);
  writeConfig(s.configFile, false, true);
  await s.review.tick();
  assert.equal(s.linkCode(), code, "toggling off keeps the open link code");
  fs.writeFileSync(s.configFile, "cloud_review:\n  enabled: true\nsend:\n  enabled: true\n", { mode: 0o600 });
  // mobile Zalo payload: uidFrom "0" -> OWN_ID, idTo = Cloud thread != OWN_ID, msgType "webchat", source "listen"
  const mobileMsg = MessageMapper.fromZaloMessage(
    userMsg("8600792602649", { uidFrom: "0", idTo: LIVE_CLOUD, dName: "Vinh", msgType: "webchat", content: `Zano ${code}`, ts: String(s.clock.now()) }),
    "listen",
    OWN_ID,
  );
  assert.equal(mobileMsg.isSelf, true);
  assert.equal(mobileMsg.senderUid, OWN_ID);
  assert.equal(mobileMsg.zaloThreadId, LIVE_CLOUD);
  s.ingest.message(mobileMsg);
  const d = s.create("Nháp chờ");
  // single tick drains >200 messages and links immediately
  await s.review.tick();
  const linkState = new LinkCloudThreadUseCase(s.db, s.accountId, s.clock.now, LoggerAdapter.silentLogger).read();
  assert.equal(linkState.kind, "linked");
  if (linkState.kind === "linked") {
    assert.equal(linkState.cloud.zaloThreadId, LIVE_CLOUD);
    assert.equal(linkState.isConfirmed, false);
  }
  assert.equal(s.linkCode(), null);
  assert.equal(s.client.calls.filter((c) => c.method === "sendMessage").length, 0);
  s.confirm();
  await s.review.tick();
  assert.equal(s.get(d.id).cloudNoticeStatus, "none", "dry_run still blocks posting notices after confirm");
  assert.equal(s.client.calls.filter((c) => c.method === "sendMessage").length, 0);
  // reply typed while paused on dry_run is skipped and not replayed
  s.ownerSays("ok", { msgId: "8600792602999", text: `Nháp ${d.shortCode}` }, { thread: LIVE_CLOUD });
  await s.review.tick();
  assert.equal(s.get(d.id).status, "pending");
  assert.equal(s.client.calls.filter((c) => c.method === "sendMessage").length, 0);
  s.cleanup();
});

test("rate limits hold drafts sent from Cloud too (2/min): the third waits and the owner is told why; Cloud posts never count", async () => {
  const s = await setup({ perMinute: 2, perHour: 5 });
  const made = [s.create("một", FRIEND_A), s.create("hai", FRIEND_B), s.create("ba", GROUP_ID)];
  await s.review.tick();
  s.clock.advance(5_000);
  for (const d of made) s.ownerSays("ok", { msgId: s.get(d.id).cloudMsgId ?? "", text: "" });
  await s.review.tick();
  assert.deepEqual(made.map((d) => s.get(d.id).status), ["sent", "sent", "pending"]);
  const third = made[2];
  assert.ok(third);
  assert.match(s.sentTo(CLOUD).at(-1) ?? "", new RegExp(`^Nháp ${third.shortCode}: chưa gửi tới "Gia đình 🏡": vượt giới hạn 2 lần/phút\\. Nháp vẫn chờ\\.$`));
  assert.equal(count(s.db, "send_attempts", "origin = 'system' AND status = 'sent'"), 6);
  s.cleanup();
});

test("start and stop: the loop ticks on its own and stops cleanly", async () => {
  const s = await setup();
  s.create("Ok anh");
  const fast = new RunCloudReviewUseCase(
    { db: s.db, accountId: s.accountId, ownUid: OWN_ID, outbound: outboundFor(s.db, s.clock.now).outbound, listenerReadyForMs: () => 60_000, log: LoggerAdapter.silentLogger, now: s.clock.now },
    { configFile: s.configFile, isDryRun: false, pollMs: 5 },
  );
  const waiting = () => new DraftRepository(s.db, s.clock.now).listWaitingForNotice(s.accountId, 600_000).length;
  fast.start();
  for (let i = 0; i < 100 && waiting() > 0; i++) await new Promise((r) => setTimeout(r, 5));
  await fast.stop();
  assert.equal(waiting(), 0);
  s.cleanup();
});
