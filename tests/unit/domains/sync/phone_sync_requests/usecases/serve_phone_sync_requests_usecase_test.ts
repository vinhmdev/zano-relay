import { test } from "node:test";
import assert from "node:assert/strict";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { SaveAccountUseCase } from "../../../../../../src/domains/identity/account/index.ts";
import { AccountSyncBusyError } from "../../../../../../src/domains/sync/account_sync/index.ts";
import { ListenerLeaseRepository } from "../../../../../../src/domains/sync/listener_leases/index.ts";
import { PhoneSyncRequestBusyError } from "../../../../../../src/domains/sync/phone_sync_requests/models/phone_sync_request_model.ts";
import { GetPhoneSyncRequestUseCase } from "../../../../../../src/domains/sync/phone_sync_requests/usecases/get_phone_sync_request_usecase.ts";
import { RequestPhoneSyncUseCase } from "../../../../../../src/domains/sync/phone_sync_requests/usecases/request_phone_sync_usecase.ts";
import { ServePhoneSyncRequestsUseCase } from "../../../../../../src/domains/sync/phone_sync_requests/usecases/serve_phone_sync_requests_usecase.ts";
import { SyncRunRepository } from "../../../../../../src/domains/sync/sync_runs/index.ts";
import { memoryDb } from "../../../../../support/database_fixture.ts";

const log = LoggerAdapter.silentLogger;

function setup(holder: "daemon" | "listen" | null) {
  const db = memoryDb();
  let t = 1_800_000_000_000;
  const now = () => t;
  const accountId = new SaveAccountUseCase(db, now).ensureAccount("7001000000000000001");
  if (holder) new ListenerLeaseRepository(db, { now }).acquire(accountId, { holderId: holder, holderKind: holder, pid: process.pid, hostname: "test" });
  const ranHere: number[] = [];
  const request = new RequestPhoneSyncUseCase(db, log, { now, runHere: async (ms) => { ranHere.push(ms); return { result: { phone_conversations: 3 }, stoppedBecause: null }; } });
  return { db, now, advance: (ms: number) => { t += ms; }, request, ranHere };
}

test("with the daemon on the lease the request is queued, the daemon runs it, and a busy daemon puts it back", async () => {
  const s = setup("daemon");
  const { request, work } = s.request.execute(42);
  assert.equal(request.status, "queued");
  assert.equal(request.runBy, "daemon");
  assert.equal(work, null);
  assert.deepEqual(s.ranHere, [], "the UI never runs it while the daemon holds the listener");
  assert.throws(() => s.request.execute(42), PhoneSyncRequestBusyError, "one open request per account");

  const outcomes = [{ status: "busy" as const }, { status: "done" as const, result: { phone_conversations: 5 }, stoppedBecause: null }];
  const runs: number[] = [];
  const serve = new ServePhoneSyncRequestsUseCase(s.db, async (ms) => { runs.push(ms); return outcomes.shift() ?? { status: "busy" }; }, log, { now: s.now });
  assert.equal(await serve.serveOnce(), true);
  assert.equal(GetPhoneSyncRequestUseCase.execute(s.db, request.id)?.status, "queued", "busy: back in the queue");
  assert.equal(await serve.serveOnce(), true);
  const done = GetPhoneSyncRequestUseCase.execute(s.db, request.id);
  assert.equal(done?.status, "done");
  assert.deepEqual(done?.result, { phone_conversations: 5 });
  assert.deepEqual(runs, [42, 42]);
  assert.equal(await serve.serveOnce(), false, "nothing left");
});

test("a queued request the daemon does not pick up in 60 s is closed with a reason; an error is recorded", async () => {
  const s = setup("daemon");
  const first = s.request.execute(1).request;
  s.advance(60_000);
  const serve = new ServePhoneSyncRequestsUseCase(s.db, async () => { throw new Error("phone did not confirm"); }, log, { now: s.now });
  assert.equal(await serve.serveOnce(), false);
  const expired = GetPhoneSyncRequestUseCase.execute(s.db, first.id);
  assert.equal(expired?.status, "error");
  assert.match(expired?.reason ?? "", /60 giây/);

  // (the fake daemon's lease is stale by now: a fresh account and lease)
  const f = setup("daemon");
  const second = f.request.execute(2).request;
  const failing = new ServePhoneSyncRequestsUseCase(f.db, async () => { throw new Error("phone did not confirm"); }, log, { now: f.now });
  assert.equal(await failing.serveOnce(), true);
  assert.equal(GetPhoneSyncRequestUseCase.execute(f.db, second.id)?.status, "error");
  assert.equal(GetPhoneSyncRequestUseCase.execute(f.db, second.id)?.reason, "phone did not confirm");
});

test("with no listener the UI runs it itself; with `listen` on the lease it is refused", async () => {
  const free = setup(null);
  const { request, work } = free.request.execute(9);
  assert.equal(request.status, "running");
  assert.equal(request.runBy, "ui");
  await work;
  assert.equal(GetPhoneSyncRequestUseCase.execute(free.db, request.id)?.status, "done");
  assert.deepEqual(free.ranHere, [9]);

  const held = setup("listen");
  assert.throws(() => held.request.execute(9), /listen/);
});

test("start/stop: the poll loop serves queued requests and stops cleanly", async () => {
  const s = setup("daemon");
  const id = s.request.execute(5).request.id;
  let served = 0;
  const serve = new ServePhoneSyncRequestsUseCase(s.db, async () => { served++; return { status: "done", result: {}, stoppedBecause: null }; }, log, { now: s.now, pollMs: 1 });
  serve.start();
  for (let i = 0; i < 100 && served === 0; i++) await new Promise((r) => setTimeout(r, 5));
  await serve.stop();
  assert.equal(served, 1);
  assert.equal(GetPhoneSyncRequestUseCase.execute(s.db, id)?.status, "done");
});

const progressAt = (stage: "waiting_phone" | "receiving", conversationsReceived: number, updatedAt: number) => ({
  stage, phoneStatus: "confirmed" as const, conversationsTotal: 90, conversationsReceived, messagesReceived: conversationsReceived * 100, idLookups: 0, updatedAt,
});

test("the daemon writes a running request's progress at every change; a late report never touches a closed request (ADR-0009)", async () => {
  const s = setup("daemon");
  const { request } = s.request.execute(0);
  assert.equal(request.sinceMs, 0, "all history is stored as since_ms 0");
  assert.equal(request.progress, null);
  const seen: Array<number | undefined> = [];
  let late: ((p: ReturnType<typeof progressAt>) => void) | null = null;
  const serve = new ServePhoneSyncRequestsUseCase(s.db, async (_ms, onProgress) => {
    onProgress(progressAt("receiving", 30, 1));
    seen.push(GetPhoneSyncRequestUseCase.execute(s.db, request.id)?.progress?.conversationsReceived);
    onProgress(progressAt("receiving", 60, 2));
    seen.push(GetPhoneSyncRequestUseCase.execute(s.db, request.id)?.progress?.conversationsReceived);
    late = onProgress;
    return { status: "done", result: { phone_conversations: 90 }, stoppedBecause: null };
  }, log, { now: s.now });
  await serve.serveOnce();
  assert.deepEqual(seen, [30, 60]);
  (late as unknown as (p: ReturnType<typeof progressAt>) => void)(progressAt("waiting_phone", 0, 3));
  const done = GetPhoneSyncRequestUseCase.execute(s.db, request.id);
  assert.equal(done?.status, "done");
  assert.equal(done?.progress?.conversationsReceived, 60, "kept after the end, and not overwritten by a late report");
});

test("a request the config UI runs itself records its progress too (ADR-0009)", async () => {
  const db = memoryDb();
  const now = () => 1_800_000_000_000;
  new SaveAccountUseCase(db, now).ensureAccount("7001000000000000001");
  let id = 0;
  let during: string | undefined;
  const request = new RequestPhoneSyncUseCase(db, log, { now, runHere: async (_ms, onProgress) => {
    await Promise.resolve();
    onProgress(progressAt("receiving", 30, 5));
    during = GetPhoneSyncRequestUseCase.execute(db, id)?.progress?.stage;
    return { result: { phone_conversations: 90 }, stoppedBecause: null };
  } });
  const started = request.execute(0);
  id = started.request.id;
  await started.work;
  assert.equal(during, "receiving", "visible while it runs");
  const done = GetPhoneSyncRequestUseCase.execute(db, id);
  assert.equal(done?.status, "done");
  assert.deepEqual(done?.progress, progressAt("receiving", 30, 5));
});

/** The error's own message matches (assert.throws with a RegExp also sees the error's name). */
const says = (re: RegExp | string) => (err: Error): boolean => new RegExp(re).test(err.message);

test("a second request names who is already pulling: this page (with its range), the daemon, or another page; never 'tiến trình khác … Dừng nó' for itself (QA df55bfe #1)", async () => {
  const db = memoryDb();
  let t = 1_800_000_000_000;
  const now = () => t;
  const accountId = new SaveAccountUseCase(db, now).ensureAccount("7001000000000000001");
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const page = new RequestPhoneSyncUseCase(db, log, { now, pid: process.pid, runHere: async () => { await gate; return { result: {}, stoppedBecause: null }; } });
  const started = page.execute(0);
  // the page's own phone sync holds the lease while it runs (as RunAccountSyncUseCase does)
  new ListenerLeaseRepository(db, { now }).acquire(accountId, { holderId: "page", holderKind: "phone_sync", pid: process.pid, hostname: "test" });
  assert.throws(() => page.execute(0), (err: Error) => err instanceof PhoneSyncRequestBusyError
    && err.message === "Trang này đang kéo lịch sử từ điện thoại (khoảng toàn bộ lịch sử), chờ xong.");
  const otherPage = new RequestPhoneSyncUseCase(db, log, { now, pid: process.pid + 1, runHere: async () => ({ result: {}, stoppedBecause: null }) });
  assert.throws(() => otherPage.execute(0), says(`^Một trang cấu hình khác đang kéo lịch sử từ điện thoại \\(yêu cầu #${started.request.id}, pid ${process.pid}, khoảng toàn bộ lịch sử\\), chờ xong\\.$`));
  release();
  await started.work;

  // the request is done but this page still holds the lease (its run has not let go yet)
  assert.throws(() => page.execute(t - 7 * 86_400_000), says(/^Trang này đang giữ listener Zalo để kéo lịch sử từ điện thoại, chờ xong\.$/));
  new ListenerLeaseRepository(db, { now }).release(accountId, "page");

  // the daemon's queued request, with a 7-day range
  new ListenerLeaseRepository(db, { now }).acquire(accountId, { holderId: "d", holderKind: "daemon", pid: process.pid, hostname: "test" });
  const queued = page.execute(t - 7 * 86_400_000).request;
  t += 1000;
  assert.throws(() => page.execute(0), says(`^Tiến trình nền đang kéo lịch sử từ điện thoại \\(yêu cầu #${queued.id}, khoảng 7 ngày \\(từ .+\\)\\), chờ xong\\.$`));
});

test("GetPhoneSyncRequestUseCase.open: the account's open request, none when all are closed or there is no account (QA df55bfe #1)", async () => {
  const empty = memoryDb();
  assert.equal(GetPhoneSyncRequestUseCase.open(empty), null);
  const s = setup("daemon");
  assert.equal(GetPhoneSyncRequestUseCase.open(s.db, { now: s.now }), null);
  const { request } = s.request.execute(5);
  assert.equal(GetPhoneSyncRequestUseCase.open(s.db, { now: s.now })?.id, request.id);
  s.advance(60_000);
  assert.equal(GetPhoneSyncRequestUseCase.open(s.db, { now: s.now }), null, "a queued request past 60 s is closed first");
});

test("a request records the run it started (daemon and page); failed requests are listed newest first with their reason, a requeued one drops its run (QA df55bfe #4)", async () => {
  const s = setup("daemon");
  const queued = s.request.execute(42).request;
  const serve = new ServePhoneSyncRequestsUseCase(s.db, async (_ms, _progress, onRunStarted) => {
    onRunStarted(501);
    throw new Error("Điện thoại đã từ chối yêu cầu.");
  }, log, { now: s.now });
  assert.equal(await serve.serveOnce(), true);
  const failed = GetPhoneSyncRequestUseCase.execute(s.db, queued.id);
  assert.equal(failed?.status, "error");
  assert.equal(failed?.runId, 501);

  // the daemon was busy: the request goes back to the queue without the run it had started
  s.advance(1_000);
  const second = s.request.execute(7).request;
  const busy = new ServePhoneSyncRequestsUseCase(s.db, async (_ms, _progress, onRunStarted) => { onRunStarted(502); return { status: "busy" }; }, log, { now: s.now });
  await busy.serveOnce();
  assert.equal(GetPhoneSyncRequestUseCase.execute(s.db, second.id)?.runId, null);
  // nobody picks it up: closed after 60 s, never had a run
  s.advance(60_000);
  const listed = GetPhoneSyncRequestUseCase.list(s.db, { now: s.now });
  assert.equal(listed.open, null);
  assert.deepEqual(listed.recentFailed.map((r) => [r.id, r.runId, r.reason]), [
    [second.id, null, "tiến trình nền không nhận yêu cầu trong 60 giây"],
    [queued.id, 501, "Điện thoại đã từ chối yêu cầu."],
  ]);

  // the page runs one itself: its run is recorded too
  const page = setup(null);
  const here = new RequestPhoneSyncUseCase(page.db, log, { now: page.now, runHere: async (_ms, _progress, onRunStarted) => { onRunStarted(77); return { result: { phone_conversations: 1 }, stoppedBecause: null }; } });
  const { request, work } = here.execute(0);
  await work;
  assert.equal(GetPhoneSyncRequestUseCase.execute(page.db, request.id)?.runId, 77);
  assert.deepEqual(GetPhoneSyncRequestUseCase.list(page.db, { now: page.now }).recentFailed, [], "a done request is not a failed one");
});

test("while this page's own 'Đồng bộ ngay' runs, a phone request is refused as 'Trang này đang đồng bộ', nothing stored; another process's sync keeps 'Một lượt đồng bộ khác' (QA df55bfe #3, round 2)", () => {
  const s = setup(null);
  const rows = () => (s.db.prepare("SELECT COUNT(*) AS n FROM phone_sync_requests").get() as { n: number }).n;
  const runs = new SyncRunRepository(s.db, s.now);
  const accountId = (s.db.prepare("SELECT id FROM accounts").get() as { id: number }).id;
  const own = runs.startRun(accountId, "sync", process.pid);
  assert.throws(() => s.request.execute(0), says(`^Trang này đang đồng bộ \\(lần #${own}\\), chờ xong rồi kéo từ điện thoại\\.$`));
  assert.equal(rows(), 0, "no error row for a request that could not start");
  assert.deepEqual(s.ranHere, []);
  runs.finishRun(own, "done", {});

  // another process (CLI `sync`, another page) is syncing: the old wording, still refused before anything is stored
  const other = runs.startRun(accountId, "sync", 4242);
  const page = new RequestPhoneSyncUseCase(s.db, log, { now: s.now, isAlive: () => true, runHere: async () => ({ result: {}, stoppedBecause: null }) });
  assert.throws(() => page.execute(0), says(/^Một lượt đồng bộ khác đang chạy \(pid 4242\); không chạy chồng\. Thử lại sau\.$/));
  assert.equal(rows(), 0);
  runs.finishRun(other, "done", {});

  // with the daemon on the lease the request is queued as before: the daemon requeues it while its own sync runs
  const d = setup("daemon");
  const dAccount = (d.db.prepare("SELECT id FROM accounts").get() as { id: number }).id;
  new SyncRunRepository(d.db, d.now).startRun(dAccount, "sync", process.pid);
  assert.equal(d.request.execute(0).request.status, "queued");
});

test("a page sync that starts in the instant before the phone run is named as this page's; an old row with the page's own pid reads the same (QA df55bfe #3, round 2)", async () => {
  const s = setup(null);
  const busy = new RequestPhoneSyncUseCase(s.db, log, {
    now: s.now,
    runHere: async () => { throw new AccountSyncBusyError(`Một lượt đồng bộ khác đang chạy (pid ${process.pid}); không chạy chồng. Thử lại sau.`, { id: 9, pid: process.pid, heartbeatAt: s.now(), phoneSync: false }); },
  });
  const { request, work } = busy.execute(0);
  await work;
  assert.equal(GetPhoneSyncRequestUseCase.execute(s.db, request.id)?.reason, "Trang này đang đồng bộ (lần #9), chờ xong rồi kéo từ điện thoại.");

  // rows stored before this fix (the owner's rows 1-2) stay as they are and read as this page's sync
  const accountId = (s.db.prepare("SELECT id FROM accounts").get() as { id: number }).id;
  const insert = s.db.prepare(`INSERT INTO phone_sync_requests (account_id, since_ms, status, run_by, requested_at, started_at, finished_at, pid, reason)
    VALUES (?, 0, 'error', 'ui', ?, ?, ?, ?, ?) RETURNING id`);
  const ownRow = Number((insert.get(accountId, s.now(), s.now(), s.now(), 98222, "Một lượt đồng bộ khác đang chạy (pid 98222); không chạy chồng. Thử lại sau.") as { id: number }).id);
  const otherRow = Number((insert.get(accountId, s.now(), s.now(), s.now(), 98222, "Một lượt đồng bộ khác đang chạy (pid 777); không chạy chồng. Thử lại sau.") as { id: number }).id);
  const stored = (id: number) => (s.db.prepare("SELECT reason FROM phone_sync_requests WHERE id = ?").get(id) as { reason: string }).reason;
  const soft = "Trang này đang đồng bộ nên chưa kéo được từ điện thoại; thử lại khi đồng bộ xong.";
  assert.equal(GetPhoneSyncRequestUseCase.execute(s.db, ownRow)?.reason, soft);
  assert.match(stored(ownRow), /pid 98222/, "the stored row is not rewritten");
  const listed = GetPhoneSyncRequestUseCase.list(s.db, { now: s.now }).recentFailed;
  assert.equal(listed.find((r) => r.id === ownRow)?.reason, soft);
  assert.equal(listed.find((r) => r.id === otherRow)?.reason, "Một lượt đồng bộ khác đang chạy (pid 777); không chạy chồng. Thử lại sau.");
});

test("early-stopped pulls (daemon and page) are stored as error with partial counts, never done", async () => {
  const daemonSide = setup("daemon");
  const req1 = daemonSide.request.execute(0).request;
  const partial = { phone_conversations: 12, phone_conversations_received: 623, messages_new: 400, errors: ["phone_sync: disk full"] };
  const reason = "disk full (đã lưu 12/623 hội thoại điện thoại đã gửi)";
  const serve = new ServePhoneSyncRequestsUseCase(daemonSide.db, async () => ({
    status: "error", result: partial, stoppedBecause: reason,
  }), log, { now: daemonSide.now });
  assert.equal(await serve.serveOnce(), true);
  const stored1 = GetPhoneSyncRequestUseCase.execute(daemonSide.db, req1.id);
  assert.equal(stored1?.status, "error");
  assert.equal(stored1?.reason, reason);
  assert.deepEqual(stored1?.result, partial);
  assert.equal(GetPhoneSyncRequestUseCase.list(daemonSide.db, { now: daemonSide.now }).recentFailed[0]?.id, req1.id);

  const pageSide = setup(null);
  const here = new RequestPhoneSyncUseCase(pageSide.db, log, {
    now: pageSide.now,
    runHere: async () => ({ result: partial, stoppedBecause: reason }),
  });
  const started = here.execute(0);
  await started.work;
  const stored2 = GetPhoneSyncRequestUseCase.execute(pageSide.db, started.request.id);
  assert.equal(stored2?.status, "error");
  assert.equal(stored2?.reason, reason);
  assert.deepEqual(stored2?.result, partial);
});

test("legacy v0.1.1 done rows with 'phone_sync: ' or 'phone sync partition ' in result.errors normalize to error on read without rewriting DB; malformed JSON is safe (F7)", () => {
  const s = setup("daemon");
  const accountId = (s.db.prepare("SELECT id FROM accounts").get() as { id: number }).id;
  const ins = s.db.prepare(`INSERT INTO phone_sync_requests (account_id, since_ms, status, run_by, requested_at, started_at, finished_at, result_json, reason)
    VALUES (?, 0, 'done', 'daemon', ?, ?, ?, ?, NULL) RETURNING id`);

  const legacyId = Number((ins.get(accountId, s.now(), s.now(), s.now(), JSON.stringify({
    phone_conversations: 12,
    errors: ["phone_sync: cannot store REAL value in INTEGER column messages.ttl"],
  })) as { id: number }).id);

  const partitionOnlyId = Number((ins.get(accountId, s.now() + 1, s.now() + 1, s.now() + 1, JSON.stringify({
    phone_conversations: 50,
    errors: ["phone sync partition p1: code 500"],
  })) as { id: number }).id);

  const falsePositiveNoteId = Number((ins.get(accountId, s.now() + 2, s.now() + 2, s.now() + 2, JSON.stringify({
    phone_conversations: 5,
    note: "phone_sync: ignore me",
    errors: [],
  })) as { id: number }).id);

  const badJsonId = Number((ins.get(accountId, s.now() + 3, s.now() + 3, s.now() + 3, "{broken-json") as { id: number }).id);
  const arrayJsonId = Number((ins.get(accountId, s.now() + 4, s.now() + 4, s.now() + 4, "[1,2,3]") as { id: number }).id);
  const nonArrayErrorsId = Number((ins.get(accountId, s.now() + 5, s.now() + 5, s.now() + 5, JSON.stringify({ errors: "phone_sync: not array" })) as { id: number }).id);

  const legacy = GetPhoneSyncRequestUseCase.execute(s.db, legacyId);
  assert.equal(legacy?.status, "error");
  assert.match(legacy?.reason ?? "", /cannot store REAL value in INTEGER column messages\.ttl.*đã lưu 12 hội thoại/);

  // raw SQLite row is never mutated
  const raw = s.db.prepare("SELECT status, reason FROM phone_sync_requests WHERE id = ?").get(legacyId) as { status: string; reason: string | null };
  assert.equal(raw.status, "done");
  assert.equal(raw.reason, null);

  const partitionRow = GetPhoneSyncRequestUseCase.execute(s.db, partitionOnlyId);
  assert.equal(partitionRow?.status, "error");
  assert.match(partitionRow?.reason ?? "", /1 phần lịch sử.*đã lưu 50 hội thoại/);
  assert.equal(GetPhoneSyncRequestUseCase.execute(s.db, falsePositiveNoteId)?.status, "done");
  assert.equal(GetPhoneSyncRequestUseCase.execute(s.db, badJsonId)?.status, "done");
  assert.equal(GetPhoneSyncRequestUseCase.execute(s.db, arrayJsonId)?.status, "done");
  assert.equal(GetPhoneSyncRequestUseCase.execute(s.db, nonArrayErrorsId)?.status, "done");

  const failedIds = GetPhoneSyncRequestUseCase.list(s.db, { now: s.now }).recentFailed.map((r) => r.id);
  assert.deepEqual(failedIds, [partitionOnlyId, legacyId]);
});

test("recentFailed never throws on a done row whose result is not the JSON we wrote, and lists exactly the rows that read as legacy stops (F7)", () => {
  const s = setup("daemon");
  const accountId = (s.db.prepare("SELECT id FROM accounts").get() as { id: number }).id;
  const ins = s.db.prepare(`INSERT INTO phone_sync_requests (account_id, since_ms, status, run_by, requested_at, started_at, finished_at, result_json, reason)
    VALUES (?, 0, 'done', 'daemon', ?, ?, ?, ?, NULL) RETURNING id`);
  const rows: Array<[string | null, boolean]> = [
    ["{bad", false], ["", false], ["5", false], ["[]", false], ['"phone_sync: x"', false], ['{"errors":"phone_sync: x"}', false],
    ['{"errors":[1,null,{"a":1}]}', false], ["{errors:['phone_sync: x']}", false], [null, false], ['{"errors":[]}', false],
    ['{"errors":["Phone_sync: x"]}', false], ['{"phone_conversations":"x"}', false], ['{"errors":null}', false],
    ['{"errors":["phone sync partition p1: code 500","phone_sync: one","phone_sync: two"]}', true],
    ['{"errors":["phone_sync: disk full"]}', true],
  ];
  const ids = rows.map(([json], i) => ({ id: Number((ins.get(accountId, s.now() + i, s.now() + i, s.now() + i, json) as { id: number }).id), isLegacy: rows[i]![1] }));
  const listed = GetPhoneSyncRequestUseCase.list(s.db, { now: s.now }).recentFailed.map((r) => r.id).sort((a, b) => a - b);
  assert.deepEqual(listed, ids.filter((r) => r.isLegacy).map((r) => r.id));
  for (const r of ids) {
    const got = GetPhoneSyncRequestUseCase.execute(s.db, r.id);
    assert.equal(got?.status, r.isLegacy ? "error" : "done", `row ${r.id} reads the same as it is listed`);
  }
});

test("rows v0.2.0 wrote read back as they are: an early stop with its reason and counts, and a done pull with skipped messages", () => {
  const s = setup("daemon");
  const accountId = (s.db.prepare("SELECT id FROM accounts").get() as { id: number }).id;
  const ins = s.db.prepare(`INSERT INTO phone_sync_requests (account_id, since_ms, status, run_by, requested_at, started_at, finished_at, result_json, reason)
    VALUES (?, 0, ?, 'daemon', ?, ?, ?, ?, ?) RETURNING id`);
  const counts = { phone_conversations: 1, phone_conversations_received: 100, phone_unresolved: 0, phone_messages_skipped: 2, phone_parts_failed: 0, messages_new: 18, messages_updated: 0, api_calls: 1 };
  const reason = "quá nhiều tin không lưu được (2/20): tin không có thời gian dùng được (đã lưu 1/100 hội thoại điện thoại đã gửi)";
  const stopped = { ...counts, phone_stopped_because: reason, errors: ["phone_sync: quá nhiều tin không lưu được (2/20): tin không có thời gian dùng được"] };
  const done = { ...counts, phone_conversations: 100, phone_stopped_because: null, errors: [] };
  const t = s.now();
  const stoppedId = Number((ins.get(accountId, "error", t, t, t, JSON.stringify(stopped), reason) as { id: number }).id);
  const doneId = Number((ins.get(accountId, "done", t + 1, t + 1, t + 1, JSON.stringify(done), null) as { id: number }).id);

  const readStopped = GetPhoneSyncRequestUseCase.execute(s.db, stoppedId);
  assert.deepEqual([readStopped?.status, readStopped?.reason, readStopped?.result], ["error", reason, stopped]);
  const readDone = GetPhoneSyncRequestUseCase.execute(s.db, doneId);
  assert.deepEqual([readDone?.status, readDone?.reason, readDone?.result], ["done", null, done]);
  assert.deepEqual(GetPhoneSyncRequestUseCase.list(s.db, { now: s.now }).recentFailed.map((r) => r.id), [stoppedId]);
});
