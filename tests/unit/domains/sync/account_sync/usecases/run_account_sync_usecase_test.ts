import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { SaveAccountUseCase } from "../../../../../../src/domains/identity/account/index.ts";
import { AccountSyncBusyError, AccountSyncPhoneSyncBlockedError, type GroupHistoryCheckpoint } from "../../../../../../src/domains/sync/account_sync/models/account_sync_summary_model.ts";
import { PhoneSyncReportService } from "../../../../../../src/domains/sync/account_sync/services/phone_sync_report_service.ts";
import { RunAccountSyncUseCase } from "../../../../../../src/domains/sync/account_sync/usecases/run_account_sync_usecase.ts";
import { SyncRunRepository } from "../../../../../../src/domains/sync/sync_runs/index.ts";
import type { GetCloudMessageResponse } from "../../../../../../src/shared/zalo/zalo_client_model.ts";
import { cloudPages, GROUP_2, GROUP_ID, groupMsg, OWN_ID, STRANGER, T0 } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { count, memoryDb, one, tickingClock } from "../../../../../support/database_fixture.ts";
import { fakeSleep, FakeZaloClient } from "../../../../../support/zalo_client_fake.ts";

const { silentLogger } = LoggerAdapter;

function make(opts: ConstructorParameters<typeof RunAccountSyncUseCase>[3] = {}) {
  const db = memoryDb();
  const client = new FakeZaloClient();
  const { sleep, delays } = fakeSleep();
  const svc = () => new RunAccountSyncUseCase(db, client, silentLogger, { delayMs: 1000, ...opts }, { sleep, now: tickingClock() });
  return { db, client, delays, svc };
}

class ZaloApiErrorLike extends Error {
  code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

/** A trigger that refuses the inserted message the way the database does: by raising `error()` (with its errcode or code) when `when` holds. */
function failOn(db: ReturnType<typeof memoryDb>, name: string, when: string, error: () => Error): void {
  db.function(`fail_${name}`, () => { throw error(); });
  db.exec(`CREATE TRIGGER tr_${name} BEFORE INSERT ON messages WHEN ${when} BEGIN SELECT fail_${name}(); END;`);
}

const checkFault = (): Error => Object.assign(new Error("CHECK constraint failed: simulated row fault"), { errcode: 275 });

const phoneMsg = (n: number, id: string, ts: number = T0) => ({
  msgId: id, cliMsgId: `cli-${id}`, uidFrom: `70010000000000${String(n).padStart(5, "0")}`, ts, msgType: 1, status: 4, content: `text-${id}`,
});

const phoneConv = (n: number, messages: ReturnType<typeof phoneMsg>[], partition = `p${n}`) => ({
  threadId: `70010000000000${String(n).padStart(5, "0")}`, type: 0, lastTs: T0, lastMsgId: `last-${n}`, lastCliMsgId: `cli-last-${n}`, respondedByMe: false, partition, messages,
});

function runPhone(db: ReturnType<typeof memoryDb>, client: FakeZaloClient) {
  return new RunAccountSyncUseCase(db, client, silentLogger, { delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0 }, { sleep: async () => {}, now: tickingClock() }).run();
}

describe("RunAccountSyncUseCase", () => {
  test("first run: account, friends, groups, members, conversations, full group history", async () => {
    const { db, client, svc } = make();
    const s = await svc().run();
    assert.equal(s.friends, 2);
    assert.equal(s.groups, 2);
    assert.equal(count(db, "accounts", "zalo_uid = ?", OWN_ID), 1);
    assert.equal(count(db, "users", "is_friend = 1"), 2);
    assert.equal(count(db, "chat_groups"), 2);
    assert.equal(count(db, "group_members", "is_active = 1"), 5);
    // 2 friend threads + 2 group threads
    assert.equal(count(db, "conversations"), 4);
    // stranger's profile fetched once via getGroupMembersInfo, others had names or are friends
    assert.equal(one<{ display_name: string }>(db, "SELECT display_name FROM users WHERE zalo_uid = ?", STRANGER).display_name, "Lê Khách");
    // 3 pages × 2 messages for GROUP_ID; GROUP_2 has no history
    assert.equal(count(db, "messages", "source = 'cloud_history'"), 6);
    const st = one<{ status: string; cursor_json: string; items_done: number }>(db, "SELECT * FROM sync_state WHERE scope = ?", `group_history:${GROUP_ID}`);
    assert.equal(st.status, "done");
    assert.equal((JSON.parse(st.cursor_json) as GroupHistoryCheckpoint).phase, "complete");
    assert.equal(st.items_done, 6);
    assert.equal(client.count("getCloudMessage"), 3 + 1);
    // isOld from each page is passed back for the next one
    const calls = client.calls.filter((c) => c.method === "getCloudMessage" && c.args[0] === GROUP_ID);
    assert.deepEqual(calls.map((c) => c.args.slice(1)), [[undefined, undefined], ["7000000000005", 0], ["7000000000003", 1]]);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs").status, "done");
    assert.equal(s.apiCalls, client.calls.length);
  });

  test("second run is idempotent and only reads the newest page of each group", async () => {
    const { db, client, svc } = make();
    await svc().run();
    const before = { messages: count(db, "messages"), users: count(db, "users"), conversations: count(db, "conversations"), members: count(db, "group_members") };
    client.calls = [];
    const s2 = await svc().run();
    assert.deepEqual({ messages: count(db, "messages"), users: count(db, "users"), conversations: count(db, "conversations"), members: count(db, "group_members") }, before);
    assert.equal(s2.ingest.messagesInserted, 0);
    assert.equal(client.count("getCloudMessage"), 2, "one top page per group, stops at a known message");
  });

  test("rate limiting: every call after the first waits for the configured gap", async () => {
    const { client, delays, svc } = make({ delayMs: 1500 });
    await svc().run();
    // tickingClock advances 1 ms per now() call, so waits are just under 1500 ms
    assert.ok(delays.length >= client.calls.length - 1);
    assert.ok(delays.every((d) => d > 1400 && d <= 1500), `unexpected delays ${delays.join(",")}`);
  });

  test("transient errors are retried with exponential backoff", async () => {
    const { client, delays, svc } = make({ retries: 3, delayMs: 1000 });
    client.failures.getAllFriends = [new Error("ECONNRESET"), new Error("502")];
    const s = await svc().run();
    assert.equal(s.friends, 2);
    assert.equal(client.count("getAllFriends"), 3);
    // base = max(1000, 2 × delayMs) = 2000; jitter keeps each wait in [50%, 100%] of base × 2^attempt
    const backoffs = delays.filter((d) => d >= 1000 && d !== 999);
    assert.ok(backoffs.some((d) => d >= 1000 && d <= 2000), `first backoff in [1000, 2000]: ${backoffs.join(",")}`);
    assert.ok(backoffs.some((d) => d >= 2000 && d <= 4000), `second backoff in [2000, 4000]: ${backoffs.join(",")}`);
  });

  test("gives up after max retries and records the failed run", async () => {
    const { db, client, svc } = make({ retries: 1 });
    client.failures.getAllFriends = [new Error("down"), new Error("down"), new Error("down")];
    await assert.rejects(() => svc().run(), /down/);
    assert.equal(client.count("getAllFriends"), 2);
    assert.equal(one<{ status: string; error: string }>(db, "SELECT status, error FROM sync_runs").status, "error");
  });

  test("history is resumable: page budget per run, continues from the checkpoint", async () => {
    const { db, client, svc } = make({ maxPagesPerGroup: 1 });
    await svc().run();
    assert.equal(count(db, "messages"), 2);
    let cur = JSON.parse(one<{ cursor_json: string }>(db, "SELECT cursor_json FROM sync_state WHERE scope = ?", `group_history:${GROUP_ID}`).cursor_json) as GroupHistoryCheckpoint;
    assert.deepEqual(cur, { phase: "backfill", lastMsgId: "7000000000005", isOld: 0, pages: 1, newest: { msgId: "7000000000006", sentAt: cur.newest?.sentAt }, catchUp: null });
    assert.ok(cur.newest && cur.newest.sentAt > 0);
    // run 2: budget 2 = 1 top page (known → stop) + 1 backfill page
    const s2 = await new RunAccountSyncUseCase(db, client, silentLogger, { delayMs: 1, maxPagesPerGroup: 2 }, { sleep: async () => {} }).run();
    assert.equal(count(db, "messages"), 4);
    assert.equal(s2.ingest.messagesInserted, 2);
    cur = JSON.parse(one<{ cursor_json: string }>(db, "SELECT cursor_json FROM sync_state WHERE scope = ?", `group_history:${GROUP_ID}`).cursor_json) as GroupHistoryCheckpoint;
    assert.equal(cur.lastMsgId, "7000000000003");
    await new RunAccountSyncUseCase(db, client, silentLogger, { delayMs: 1, maxPagesPerGroup: 5 }, { sleep: async () => {} }).run();
    assert.equal(count(db, "messages"), 6);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = ?", `group_history:${GROUP_ID}`).status, "done");
  });

  test("more than maxPagesPerGroup pages of new messages between runs leave no gap (review #2)", async () => {
    const { db, client } = make();
    const run = () => new RunAccountSyncUseCase(db, client, silentLogger, { delayMs: 1, maxPagesPerGroup: 2 }, { sleep: async () => {} }).run();
    await run();
    await run();
    assert.equal(count(db, "messages", "conversation_id IN (SELECT id FROM conversations WHERE zalo_thread_id = ?)", GROUP_ID), 6);
    // 3 new pages (6 messages) arrive; each run may read only 2 pages
    const mk = (ids: string[], last: string, i: number): GetCloudMessageResponse => ({
      ...(cloudPages()[0] as GetCloudMessageResponse),
      groupMsgs: ids.map((id) => groupMsg(id, { content: `mới ${id}`, ts: String(T0 + i * 60_000) })), lastMsgId: last, hasMore: 1,
    });
    client.pages[GROUP_ID] = [
      mk(["7000000000016", "7000000000015"], "7000000000015", 3), mk(["7000000000014", "7000000000013"], "7000000000013", 2),
      mk(["7000000000012", "7000000000011"], "7000000000011", 1), ...cloudPages(),
    ];
    await run();
    let cur = JSON.parse(one<{ cursor_json: string }>(db, "SELECT cursor_json FROM sync_state WHERE scope = ?", `group_history:${GROUP_ID}`).cursor_json) as GroupHistoryCheckpoint;
    assert.equal(cur.catchUp?.lastMsgId, "7000000000013", "unfinished catch-up walk is saved");
    assert.equal(cur.catchUp?.boundary?.msgId, "7000000000006");
    await run();
    cur = JSON.parse(one<{ cursor_json: string }>(db, "SELECT cursor_json FROM sync_state WHERE scope = ?", `group_history:${GROUP_ID}`).cursor_json) as GroupHistoryCheckpoint;
    assert.equal(cur.catchUp, null);
    assert.equal(cur.newest?.msgId, "7000000000016");
    await run();
    const ids = db.prepare("SELECT msg_id FROM messages WHERE msg_id LIKE '70000000000%' ORDER BY msg_id").all().map((r) => String(r.msg_id));
    assert.equal(ids.length, 12);
    assert.deepEqual(ids.filter((id) => id >= "7000000000011"), ["7000000000011", "7000000000012", "7000000000013", "7000000000014", "7000000000015", "7000000000016"]);
  });

  test("backfill follows the zca-js paging rule: an empty unfiltered page that moves the paging position is not the end (review #8)", async () => {
    const { db, client } = make();
    const pages = cloudPages();
    const emptyMoving: GetCloudMessageResponse = { ...(pages[0] as GetCloudMessageResponse), groupMsgs: [], lastMsgId: "7000000000004", isFiltered: 0, hasMore: 1 };
    client.pages[GROUP_ID] = [pages[0] as GetCloudMessageResponse, emptyMoving, ...pages.slice(1)];
    await new RunAccountSyncUseCase(db, client, silentLogger, { delayMs: 1 }, { sleep: async () => {} }).run();
    assert.equal(count(db, "messages", "source = 'cloud_history'"), 6);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = ?", `group_history:${GROUP_ID}`).status, "done");
    // an empty filtered page ends it
    const b = make();
    b.client.pages[GROUP_ID] = [pages[0] as GetCloudMessageResponse, { ...emptyMoving, isFiltered: 1 }, ...pages.slice(1)];
    await new RunAccountSyncUseCase(b.db, b.client, silentLogger, { delayMs: 1 }, { sleep: async () => {} }).run();
    assert.equal(count(b.db, "messages", "source = 'cloud_history'"), 2);
    assert.equal(one<{ status: string }>(b.db, "SELECT status FROM sync_state WHERE scope = ?", `group_history:${GROUP_ID}`).status, "done");
  });

  test("group listing resumes after the last stored group id even if the group list shifted (review #10)", async () => {
    const { db, client, svc } = make({ groupInfoBatch: 1, groupHistory: false });
    const real = client.getGroupInfo.bind(client);
    let n = 0;
    client.getGroupInfo = async (ids) => {
      n++;
      if (n === 2) throw new Error("network");
      return real(ids);
    };
    await assert.rejects(() => new RunAccountSyncUseCase(db, client, silentLogger, { delayMs: 1, retries: 0, groupInfoBatch: 1, groupHistory: false }, { sleep: async () => {} }).run(), /network/);
    client.getGroupInfo = real;
    // GROUP_ID is left and a newer group is joined: same count, every index shifts
    const g1 = client.groups[GROUP_2];
    assert.ok(g1);
    const NEW = "4001000000000000503";
    client.groups = { [GROUP_2]: g1, [NEW]: { ...g1, groupId: NEW, name: "Nhóm mới" } };
    client.calls = [];
    await svc().run();
    const fetched = client.calls.filter((c) => c.method === "getGroupInfo").map((c) => c.args[0]);
    assert.deepEqual(fetched, [[GROUP_2], [NEW]], "nothing after the last stored id is skipped");
  });

  test("an interrupted group listing resumes at the saved batch", async () => {
    const { db, client, svc } = make({ groupInfoBatch: 1, groupHistory: false });
    // first batch (GROUP_ID) succeeds, second batch (GROUP_2) fails with retries disabled
    const real = client.getGroupInfo.bind(client);
    let n = 0;
    client.getGroupInfo = async (ids) => {
      n++;
      if (n === 2) throw new Error("network");
      return real(ids);
    };
    await assert.rejects(() => new RunAccountSyncUseCase(db, client, silentLogger, { delayMs: 1, retries: 0, groupInfoBatch: 1, groupHistory: false }, { sleep: async () => {} }).run(), /network/);
    assert.equal(count(db, "chat_groups", "name IS NOT NULL"), 1);
    const st = JSON.parse(one<{ cursor_json: string }>(db, "SELECT cursor_json FROM sync_state WHERE scope = 'groups'").cursor_json) as { lastGroupId: string };
    assert.deepEqual(st, { lastGroupId: GROUP_ID });
    client.getGroupInfo = real;
    client.calls = [];
    await svc().run();
    const fetched = client.calls.filter((c) => c.method === "getGroupInfo").map((c) => c.args[0]);
    assert.deepEqual(fetched, [[GROUP_2]], "resumes with the second group only");
    assert.equal(count(db, "chat_groups", "name IS NOT NULL"), 2);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'groups'").status, "done");
  });

  test("-69 from getCloudMessage ends the backfill without retrying", async () => {
    const { db, client, svc } = make({ retries: 3 });
    client.failures.getCloudMessage = [new ZaloApiErrorLike("Stop retry", -69)];
    await svc().run();
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = ?", `group_history:${GROUP_ID}`).status, "done");
    assert.equal(count(db, "messages"), 0);
  });

  test("phone sync stores 1-1 history and skips unresolved threads", async () => {
    const { db, client, svc } = make({ groupHistory: false, phoneSince: T0 - 86_400_000 * 14 });
    const s = await svc().run();
    assert.equal(client.count("syncMessages"), 1);
    assert.equal(s.phoneConversations, 1);
    assert.equal(s.phoneUnresolved, 1);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 3);
    assert.equal(count(db, "attachments"), 1);
    const conv = one<{ thread_type: string }>(db, "SELECT c.thread_type FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.source = 'phone_sync' LIMIT 1");
    assert.equal(conv.thread_type, "user");
    assert.equal(count(db, "messages", "is_self = 1 AND sender_zalo_uid = ?", OWN_ID), 1);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "done");
  });

  test("phone sync of all history asks the phone from epoch 0 and stores what it sends (ADR-0009)", async () => {
    const { db, client, svc } = make({ groupHistory: false, contacts: false, groups: false, phoneSince: 0 });
    await svc().run();
    assert.deepEqual(client.calls.filter((c) => c.method === "syncMessages").map((c) => c.args[0]), [0]);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 3);
    assert.equal((JSON.parse(one<{ cursor_json: string }>(db, "SELECT cursor_json FROM sync_state WHERE scope = 'phone_sync'").cursor_json) as { from: number }).from, 0);
  });

  test("re-running a phone sync over the same range adds no message twice, the cli-id-only one included (ADR-0009)", async () => {
    const { db, svc } = make({ groupHistory: false, contacts: false, groups: false, phoneSince: 0 });
    const first = await svc().run();
    assert.equal(first.ingest.messagesInserted, 3);
    const rows = () => db.prepare("SELECT msg_id, content_text FROM messages WHERE source = 'phone_sync' ORDER BY msg_id").all();
    const before = rows();
    assert.ok(before.some((r) => String((r as { msg_id: string }).msg_id).startsWith("cli:")), "the fixture has a message with msgId \"0\"");
    const second = await svc().run();
    assert.equal(second.ingest.messagesInserted, 0);
    assert.equal(second.phoneConversations, 1);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 3);
    assert.equal(count(db, "attachments"), 1);
    assert.deepEqual(rows(), before);
  });

  test("phone sync reports progress (CLI lines + callback) and paces every id lookup through the account's pacer (ADR-0009)", async () => {
    const db = memoryDb();
    const client = new FakeZaloClient();
    client.phoneIdLookups = 3;
    const lines: string[] = [];
    const log = { ...silentLogger, info: (m: string) => { lines.push(m); } };
    const waits: string[] = [];
    const limiter = { wait: async () => { waits.push(client.calls.at(-1)?.method ?? "start"); } };
    const progress: Array<{ stage: string; idLookups: number; phoneStatus: string | null; conversationsTotal: number | null; messagesReceived: number }> = [];
    const s = await new RunAccountSyncUseCase(db, client, log, { delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0 }, {
      sleep: async () => {}, now: tickingClock(), limiter, onPhoneProgress: (p) => progress.push(p),
    }).run();

    // one wait before the sync request and one before each of the 3 id lookups, every one counted as an API call
    assert.equal(client.count("decryptGlobalID"), 3);
    assert.deepEqual(waits.slice(-4), ["fetchAccountInfo", "syncMessages", "decryptGlobalID", "decryptGlobalID"]);
    assert.equal(s.apiCalls, client.calls.length);
    assert.deepEqual([...new Set(progress.map((p) => p.stage))], ["waiting_phone", "receiving", "resolving_ids", "saving"]);
    assert.equal(progress.at(-1)?.idLookups, 3);
    assert.equal(progress.at(-1)?.conversationsTotal, 2);
    assert.equal(progress.at(-1)?.messagesReceived, 3);
    assert.ok(progress.some((p) => p.phoneStatus === "waiting_confirm"));
    const shown = lines.join("\n");
    assert.match(shown, /Đồng bộ từ điện thoại từ toàn bộ lịch sử/);
    assert.match(shown, /Điện thoại: đang chờ bấm xác nhận trên điện thoại\./);
    assert.match(shown, /Điện thoại: đã nhận 2\/2 hội thoại, 3 tin\./);
    assert.match(shown, /hỏi Zalo id thật \(lượt 3, có giãn nhịp\)/);
    assert.match(shown, /Điện thoại: đang lưu 3 tin của 2 hội thoại\./);
    assert.doesNotMatch(shown, /phone sync: \{/, "no raw JSON lines any more");
  });

  test("a stop during the id lookups ends the phone sync as stopped, nothing half-saved (ADR-0009)", async () => {
    const db = memoryDb();
    const client = new FakeZaloClient();
    client.phoneIdLookups = 5;
    const stopper = new AbortController();
    let waited = 0;
    const limiter = { wait: async () => { waited++; if (client.count("decryptGlobalID") === 2) stopper.abort(); } };
    await assert.rejects(new RunAccountSyncUseCase(db, client, silentLogger, { delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0 }, {
      sleep: async () => {}, now: tickingClock(), limiter, signal: stopper.signal,
    }).run(), /dừng giữa chừng/);
    assert.equal(client.count("decryptGlobalID"), 2);
    assert.ok(waited >= 3);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 0);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "error");
  });

  test("--phone-sync is refused while a live listen run owns the account; stale rows are ignored (review #7)", async () => {
    const db = memoryDb();
    const client = new FakeZaloClient();
    const clock = tickingClock();
    const runs = new SyncRunRepository(db, clock);
    const acc = new SaveAccountUseCase(db, clock).ensureAccount(OWN_ID);
    runs.startRun(acc, "listen", 424242);
    const opts = { delayMs: 1, groupHistory: false, phoneSince: T0 - 86_400_000 };
    // live: pid alive and heartbeat fresh → refused before any Zalo call
    await assert.rejects(
      () => new RunAccountSyncUseCase(db, client, silentLogger, opts, { sleep: async () => {}, now: clock, isAlive: () => true }).run(),
      (err: Error) => err instanceof AccountSyncPhoneSyncBlockedError && /listen/.test(err.message) && /424242/.test(err.message),
    );
    assert.equal(client.calls.length, 0);
    // the process is gone → the row is marked stale and phone sync runs
    await new RunAccountSyncUseCase(db, client, silentLogger, opts, { sleep: async () => {}, now: clock, isAlive: () => false }).run();
    assert.equal(client.count("syncMessages"), 1);
    assert.equal(one<{ status: string; error: string }>(db, "SELECT status, error FROM sync_runs WHERE command = 'listen'").status, "error");
    // a plain sync (no phone sync) is never blocked by listen
    runs.startRun(acc, "listen", 424243);
    await new RunAccountSyncUseCase(db, client, silentLogger, { delayMs: 1, groupHistory: false }, { sleep: async () => {}, now: clock, isAlive: () => true }).run();
  });

  test("a --phone-sync run records phone_sync = 1, its pid, and refreshes its heartbeat while running (round 2 #4)", async () => {
    const { db, client } = make();
    const real = client.syncFromPhone.bind(client);
    let during: { pid: number; phone_sync: number; heartbeat_at: number; started_at: number } | null = null;
    client.syncFromPhone = async (o) => {
      await new Promise((r) => setTimeout(r, 30));
      during = one(db, "SELECT pid, phone_sync, heartbeat_at, started_at FROM sync_runs WHERE command = 'sync'");
      return real(o);
    };
    await new RunAccountSyncUseCase(db, client, silentLogger, { delayMs: 1, groupHistory: false, phoneSince: T0 - 86_400_000, heartbeatMs: 5 }, { sleep: async () => {}, now: tickingClock() }).run();
    assert.ok(during);
    const d = during as { pid: number; phone_sync: number; heartbeat_at: number; started_at: number };
    assert.equal(d.pid, process.pid);
    assert.equal(d.phone_sync, 1);
    assert.ok(d.heartbeat_at > d.started_at, "heartbeat refreshed during the run");
    // a plain sync is recorded with phone_sync = 0
    await new RunAccountSyncUseCase(db, client, silentLogger, { delayMs: 1, groupHistory: false }, { sleep: async () => {} }).run();
    assert.equal(count(db, "sync_runs", "command = 'sync' AND phone_sync = 0"), 1);
  });

  test("two syncs of one account never overlap, in any process; a dead run does not block", async () => {
    const { db, client } = make();
    const accountId = new SaveAccountUseCase(db).ensureAccount(OWN_ID);
    const runs = new SyncRunRepository(db);
    const other = runs.startRun(accountId, "sync", 424242);
    const svc = (isAlive: (pid: number) => boolean) => new RunAccountSyncUseCase(db, client, silentLogger, { delayMs: 1, groupHistory: false }, { sleep: async () => {}, isAlive });
    await assert.rejects(svc(() => true).run(), AccountSyncBusyError);
    assert.equal(count(db, "sync_runs", "command = 'sync'"), 1, "the refused run left no row");
    // the other process died: its row is marked stale and this run goes ahead
    await svc(() => false).run();
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE id = ?", other).status, "error");
    // a running sync in this process blocks a second one started meanwhile
    const slow = client.getAllFriends.bind(client);
    let unblock: () => void = () => {};
    client.getAllFriends = () => new Promise((r) => { unblock = () => r(slow()); });
    const first = svc((pid) => pid === process.pid).run();
    await new Promise((r) => setTimeout(r, 5));
    await assert.rejects(svc((pid) => pid === process.pid).run(), AccountSyncBusyError);
    unblock();
    await first;
  });

  test("scopes: contacts only, groups without history, history without member refresh", async () => {
    const contacts = make({ contacts: true, groups: false, groupHistory: false });
    const s1 = await contacts.svc().run();
    assert.equal(s1.friends, 2);
    assert.equal(contacts.client.count("getAllGroups") + contacts.client.count("getGroupInfo") + contacts.client.count("getCloudMessage"), 0);

    const groups = make({ contacts: false, groups: true, groupHistory: false });
    const s2 = await groups.svc().run();
    assert.equal(groups.client.count("getAllFriends"), 0);
    assert.equal(s2.groups, 2);
    assert.equal(groups.client.count("getCloudMessage"), 0);

    const history = make({ contacts: false, groups: false, groupHistory: true });
    await history.svc().run();
    assert.equal(history.client.count("getGroupInfo"), 0, "group ids only, no member refresh");
    assert.equal(count(history.db, "messages", "source = 'cloud_history'"), 6);
  });

  test("phone sync over the daemon's own listener: no lease taken, listener not restarted", async () => {
    const { db, client } = make();
    const accountId = new SaveAccountUseCase(db).ensureAccount(OWN_ID);
    // the daemon holds the lease and a live listen run
    const runs = new SyncRunRepository(db);
    runs.startRun(accountId, "listen");
    const seen: Array<boolean | undefined> = [];
    const real = client.syncFromPhone.bind(client);
    client.syncFromPhone = (o) => {
      seen.push(o.listenerRunning);
      return real(o);
    };
    const s = await new RunAccountSyncUseCase(db, client, silentLogger, {
      delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: T0 - 86_400_000, viaOwnListener: true,
    }, { sleep: async () => {} }).run();
    assert.deepEqual(seen, [true]);
    assert.ok(s.phoneConversations > 0);
    assert.equal(count(db, "listener_leases"), 0);
  });

  test("a CLI phone sync whose listener lease is taken over stops at once and fails (review plausible 4)", async () => {
    const { db, client } = make();
    let open: () => void = () => {};
    client.phoneGate = new Promise<void>((r) => { open = r; });
    const running = new RunAccountSyncUseCase(db, client, silentLogger, {
      delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: T0 - 86_400_000, leaseHeartbeatMs: 5,
    }, { sleep: async () => {} }).run();
    // wait until the phone sync is in flight and holds the lease, then another process takes it over
    for (let i = 0; i < 200 && client.count("syncMessages") === 0; i++) await new Promise((r) => setTimeout(r, 2));
    assert.equal(count(db, "listener_leases", "holder_kind = 'phone_sync'"), 1);
    db.prepare("UPDATE listener_leases SET holder_id = 'other-process', holder_kind = 'daemon'").run();
    const s = await running;
    open();
    assert.match(s.errors.join("\n"), /phone_sync: mất quyền giữ listener/);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "error");
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");
    assert.equal(count(db, "listener_leases", "holder_id = 'other-process'"), 1, "the new owner's lease is left alone");
  });

  test("phone sync isolates row faults and unusable timestamps, continuing all conversations and finishing as done with skipped count", async () => {
    const { db, client } = make();
    // one value the table refuses (CHECK, errcode 275), as SQLite reports it, for one message of conv 2
    failOn(db, "row_fault", "NEW.msg_id = 'bad-row'", checkFault);
    client.phone = {
      errors: [],
      conversations: [
        phoneConv(1, [phoneMsg(1, "m1")]),
        phoneConv(2, [phoneMsg(2, "bad-ts", 18446744073709552000), phoneMsg(2, "bad-row"), phoneMsg(2, "m2-ok")]),
        phoneConv(3, [phoneMsg(3, "m3")]),
      ],
    };
    const s = await runPhone(db, client);
    assert.equal(s.phoneConversations, 3);
    assert.equal(s.phoneConversationsReceived, 3);
    assert.equal(s.phoneMessagesSkipped, 2);
    assert.equal(s.phonePartsFailed, 0);
    assert.equal(s.phoneStoppedBecause, null, "2 odd messages in 5 are few: the pull is done");
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 3);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "done");
  });

  test("one odd message in a 3-message pull is not a systematic refusal: the pull is done (F1)", async () => {
    const { db, client } = make();
    failOn(db, "row_fault", "NEW.msg_id = 'bad-row'", checkFault);
    client.phone = { errors: [], conversations: [phoneConv(1, [phoneMsg(1, "bad-row"), phoneMsg(1, "ok-1"), phoneMsg(1, "ok-2")])] };
    const s = await runPhone(db, client);
    assert.equal(s.phoneMessagesSkipped, 1);
    assert.equal(s.phoneStoppedBecause, null);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 2);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "done");
  });

  test("a pull in which every message is refused ends as an error with counts, never as done (F1)", async () => {
    const { db, client } = make();
    failOn(db, "row_fault", "1", checkFault);
    client.phone = { errors: [], conversations: [phoneConv(1, [phoneMsg(1, "a")]), phoneConv(2, [phoneMsg(2, "b")]), phoneConv(3, [phoneMsg(3, "c")]), phoneConv(4, [phoneMsg(4, "d")])] };
    const s = await runPhone(db, client);
    assert.match(s.phoneStoppedBecause ?? "", /^quá nhiều tin không lưu được \(4\/4 tin\): 4 tin bị cơ sở dữ liệu từ chối \(CHECK constraint failed: simulated row fault ×4\) \(đã lưu tin của 0\/4 hội thoại/);
    assert.equal(s.phoneTooManyNotStored, true);
    assert.equal(s.phoneConversations, 0);
    assert.equal(s.phoneConversationsWithoutMessages, 4);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 0);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "error");
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");
  });

  test("odd messages clustered in the first conversations of a large feed, below the final threshold: done, every other message stored, exact count (F1, judged at the end)", async () => {
    const { db, client } = make();
    failOn(db, "row_fault", "NEW.msg_id LIKE 'bad-%'", checkFault);
    // 100 conversations of 3 messages; the 6 refused ones are all in the first two conversations (running totals would call that everything refused)
    client.phone = {
      errors: [],
      conversations: Array.from({ length: 100 }, (_, i) => phoneConv(i + 1, [0, 1, 2].map((k) => phoneMsg(i + 1, i < 2 ? `bad-${i}-${k}` : `m${i}-${k}`)))),
    };
    const s = await runPhone(db, client);
    assert.equal(s.phoneStoppedBecause, null, "6 refused of 300 (2 %) is below the threshold");
    assert.equal(s.phoneTooManyNotStored, false);
    assert.equal(s.phoneMessagesSkipped, 6);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 294, "all the others are stored");
    assert.equal(s.phoneConversations, 98);
    assert.equal(s.phoneConversationsWithoutMessages, 2);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "done");
  });

  test("a cluster of messages without a usable time at the start of a large feed, below the threshold, is done with the exact count", async () => {
    const { db, client } = make();
    // the first 3 conversations (12 of 160 messages, 7.5 %) have no usable time at all; the rest are stored
    client.phone = {
      errors: [],
      conversations: Array.from({ length: 40 }, (_, i) => phoneConv(i + 1, [0, 1, 2, 3].map((k) => phoneMsg(i + 1, `m${i}-${k}`, i < 3 ? Number.NaN : T0)))),
    };
    const s = await runPhone(db, client);
    assert.equal(s.phoneStoppedBecause, null);
    assert.equal(s.phoneMessagesSkipped, 12);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 148);
    assert.equal(s.phoneConversations, 37);
    assert.equal(s.phoneConversationsWithoutMessages, 3);
  });

  test("QA's feed shape (a quarter of the messages without a usable time, the rest stored) is an error with everything storable stored, and says the two causes apart", async () => {
    const { db, client } = make();
    failOn(db, "row_fault", "NEW.msg_id LIKE 'bad-%'", checkFault);
    // 160 messages: the first 11 conversations (44) have no usable time, conversation 12 has 2 refused by the database
    client.phone = {
      errors: [],
      conversations: Array.from({ length: 40 }, (_, i) => phoneConv(i + 1, [0, 1, 2, 3].map((k) => phoneMsg(i + 1, i === 11 && k < 2 ? `bad-${k}` : `m${i}-${k}`, i < 11 ? Number.NaN : T0)))),
    };
    const s = await runPhone(db, client);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 114, "every storable message is stored before it ends");
    assert.equal(s.phoneMessagesSkipped, 46);
    assert.equal(s.phoneTooManyNotStored, true);
    assert.match(s.phoneStoppedBecause ?? "", /^quá nhiều tin không lưu được \(46\/160 tin; các tin còn lại đã lưu\): 44 tin không có thời gian dùng được; 2 tin bị cơ sở dữ liệu từ chối \(CHECK constraint failed: simulated row fault ×2\)/);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");
  });

  test("the same cluster above the final threshold: error with counts and reasons, every storable message already stored, and no advice to run again for the messages not stored (F1)", async () => {
    const { db, client } = make();
    failOn(db, "row_fault", "NEW.msg_id LIKE 'bad-%'", checkFault);
    // 6 refused of 40 (15 %), all at the start: the save goes on to the end and the verdict comes after it
    client.phone = {
      errors: [],
      conversations: Array.from({ length: 40 }, (_, i) => phoneConv(i + 1, [phoneMsg(i + 1, i < 6 ? `bad-${i}` : `m${i}`)])),
    };
    const s = await runPhone(db, client);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 34, "everything storable is stored before it ends");
    assert.equal(s.phoneTooManyNotStored, true);
    assert.match(s.phoneStoppedBecause ?? "", /^quá nhiều tin không lưu được \(6\/40 tin; các tin còn lại đã lưu\): 6 tin bị cơ sở dữ liệu từ chối \(CHECK constraint failed: simulated row fault ×6\) \(đã lưu tin của 34\/40 hội thoại/);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "error");
    const said = PhoneSyncReportService.describeEnd(PhoneSyncReportService.toResult(s), s.phoneStoppedBecause);
    assert.doesNotMatch(said, /Chạy lại để bổ sung/);
    assert.match(said, /vẫn không lưu được khi chạy lại/);
  });

  test("failed history parts and too many refusals together are both named (F1, F2)", async () => {
    const { db, client } = make();
    failOn(db, "row_fault", "NEW.msg_id LIKE 'bad-%'", checkFault);
    client.phone = {
      errors: [{ partition: "p-lost", code: 500 }],
      conversations: Array.from({ length: 20 }, (_, i) => phoneConv(i + 1, [phoneMsg(i + 1, i < 5 ? `bad-${i}` : `m${i}`)])),
    };
    const s = await runPhone(db, client);
    assert.match(s.phoneStoppedBecause ?? "", /^điện thoại không gửi được 1 phần lịch sử; quá nhiều tin không lưu được \(5\/20 tin/);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 15);
    const said = PhoneSyncReportService.describeEnd(PhoneSyncReportService.toResult(s), s.phoneStoppedBecause);
    assert.match(said, /Chạy lại chỉ bổ sung được các phần lịch sử điện thoại không gửi được/);
  });

  test("our own bug that hits every message (ERR_INVALID_ARG_TYPE) stops the pull with its code (F1)", async () => {
    const { db, client } = make();
    failOn(db, "arg_type", "1", () => Object.assign(new TypeError("Provided value cannot be bound to SQLite parameter 3."), { code: "ERR_INVALID_ARG_TYPE" }));
    client.phone = { errors: [], conversations: [phoneConv(1, [phoneMsg(1, "a"), phoneMsg(1, "b")]), phoneConv(2, [phoneMsg(2, "c")])] };
    const s = await runPhone(db, client);
    assert.match(s.phoneStoppedBecause ?? "", /quá nhiều tin không lưu được \(3\/3 tin\): 3 tin bị cơ sở dữ liệu từ chối \(ERR_INVALID_ARG_TYPE ×3\)/);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");
  });

  test("a refusal that is not about one value (FOREIGN KEY) stops the pull with its reason and keeps what is stored (F1)", async () => {
    const { db, client } = make();
    failOn(db, "fk", "NEW.msg_id = 'fk-bad'", () => Object.assign(new Error("FOREIGN KEY constraint failed"), { errcode: 787 }));
    client.phone = { errors: [], conversations: [phoneConv(1, [phoneMsg(1, "m1")]), phoneConv(2, [phoneMsg(2, "fk-bad")]), phoneConv(3, [phoneMsg(3, "m3")])] };
    const s = await runPhone(db, client);
    assert.equal(s.phoneMessagesSkipped, 0, "it is not skipped as an odd message");
    assert.equal(s.phoneStoppedBecause, "FOREIGN KEY constraint failed (đã lưu tin của 1/3 hội thoại điện thoại đã gửi)");
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 1);
  });

  test("failed history parts make the pull an error after everything that arrived is stored, and the stored count is not inflated (F2)", async () => {
    const { db, client } = make();
    client.phone = {
      errors: [{ partition: "p9", code: 500 }],
      conversations: [
        phoneConv(1, [phoneMsg(1, "m1")]),
        phoneConv(2, [phoneMsg(2, "m2")], "p9"),
        phoneConv(3, [phoneMsg(3, "m3")]),
      ],
    };
    const s = await runPhone(db, client);
    assert.equal(s.phonePartsFailed, 1);
    assert.equal(s.phoneStoppedBecause, "điện thoại không gửi được 1 phần lịch sử (đã lưu tin của 2/3 hội thoại điện thoại đã gửi)");
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 3, "everything that arrived is stored before the pull ends");
    assert.equal(s.phoneConversations, 2, "the conversation whose part failed is not counted as whole");
    assert.equal(s.phoneConversationsWithoutMessages, 0);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "error");
    const run = one<{ status: string; error: string }>(db, "SELECT status, error FROM sync_runs WHERE command = 'sync'");
    assert.equal(run.status, "error");
    assert.match(run.error, /phone sync partition p9: code 500/);
  });

  test("conversations whose messages were all unusable are counted apart, never as stored (QA-F1)", async () => {
    const { db, client } = make();
    const good = Array.from({ length: 10 }, (_, i) => phoneConv(i + 1, [phoneMsg(i + 1, `g${i}`)]));
    client.phone = {
      errors: [],
      conversations: [...good, phoneConv(11, [phoneMsg(11, "x1", Number.NaN), phoneMsg(11, "x2", Number.NaN)]), phoneConv(12, [])],
    };
    const s = await runPhone(db, client);
    assert.equal(s.phoneStoppedBecause, null);
    assert.equal(s.phoneConversationsReceived, 12);
    assert.equal(s.phoneConversations, 10, "only conversations with a message in the archive");
    assert.equal(s.phoneConversationsWithoutMessages, 2, "the one with only unusable messages, and the one with none");
    assert.equal(s.phoneMessagesSkipped, 2);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 10);
  });

  test("a stop raised from a timer while a large feed is being saved ends the pull stopped, keeps what is stored and never reports done (F3, QA-N2)", async () => {
    const { db, client } = make();
    client.phone = { errors: [], conversations: Array.from({ length: 4000 }, (_, i) => phoneConv(i + 1, [phoneMsg(i + 1, `m${i}`)])) };
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 25);
    await assert.rejects(
      () => new RunAccountSyncUseCase(db, client, silentLogger, { delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0 }, { sleep: async () => {}, signal: stop.signal }).run(),
      /dừng giữa chừng/,
    );
    clearTimeout(timer);
    const stored = count(db, "messages", "source = 'phone_sync'");
    assert.ok(stored > 0 && stored < 4000, `partly stored, not all and not none: ${stored}`);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "stopped");
    assert.notEqual(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "done");
  });

  test("the loss of the listener lease while saving ends the pull as an error with that reason and keeps what is stored (F3)", async () => {
    const { db, client } = make();
    client.phone = { errors: [], conversations: Array.from({ length: 4000 }, (_, i) => phoneConv(i + 1, [phoneMsg(i + 1, `m${i}`)])) };
    const running = new RunAccountSyncUseCase(db, client, silentLogger, {
      delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0, leaseHeartbeatMs: 5,
    }, { sleep: async () => {} }).run();
    // another process takes the lease once the pull is storing
    for (let i = 0; i < 2000 && count(db, "messages", "source = 'phone_sync'") === 0; i++) await new Promise((r) => setTimeout(r, 1));
    db.prepare("UPDATE listener_leases SET holder_id = 'other-process', holder_kind = 'daemon'").run();
    const s = await running;
    const stored = count(db, "messages", "source = 'phone_sync'");
    assert.ok(stored > 0 && stored < 4000, `partly stored: ${stored}`);
    assert.match(s.phoneStoppedBecause ?? "", /^mất quyền giữ listener/);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");
  });

  test("a writer that gets in between two conversations does not break the save (QA-N2)", async () => {
    const { db, client } = make();
    client.phone = { errors: [], conversations: Array.from({ length: 300 }, (_, i) => phoneConv(i + 1, [phoneMsg(i + 1, `m${i}`)])) };
    let writes = 0;
    const writer = setInterval(() => {
      db.prepare("INSERT INTO sync_state (account_id, scope, status, updated_at) VALUES (1, ?, 'done', 1)").run(`other-writer-${writes++}`);
    }, 1);
    let s;
    try {
      s = await runPhone(db, client);
    } finally {
      clearInterval(writer);
    }
    assert.ok(writes > 0, "the writer really ran during the save");
    assert.equal(s.phoneStoppedBecause, null);
    assert.equal(s.phoneConversations, 300);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 300);
  });

  test("a run row that stays locked is retried and closed with its counts, or left for the next start without hiding the pull's own result (QA-N1)", async () => {
    const { db, client } = make();
    let refusals = 2;
    db.function("fail_busy", () => {
      if (refusals-- > 0) throw Object.assign(new Error("database is locked"), { errcode: 5 });
      return 0;
    });
    db.exec("CREATE TRIGGER tr_busy_end BEFORE UPDATE ON sync_runs WHEN NEW.status != 'running' AND fail_busy() = 1 BEGIN SELECT 1; END;");
    client.phone = { errors: [], conversations: [phoneConv(1, [phoneMsg(1, "m1")])] };
    const delays: number[] = [];
    const s = await new RunAccountSyncUseCase(db, client, silentLogger, { delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0 }, {
      sleep: async (ms) => { delays.push(ms); },
    }).run();
    assert.equal(s.phoneConversations, 1);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "done", "closed after the retries");
    assert.ok(delays.filter((d) => d >= 500).length >= 2, `it waited between the attempts: ${delays.join(",")}`);

    // a database that stays locked: the pull's own result still comes back, and the row is left for the next start to settle
    const stuck = make();
    stuck.db.function("fail_busy2", () => { throw Object.assign(new Error("database is locked"), { errcode: 5 }); });
    stuck.db.exec("CREATE TRIGGER tr_stuck_end BEFORE UPDATE ON sync_runs WHEN NEW.status != 'running' AND fail_busy2() = 1 BEGIN SELECT 1; END;");
    stuck.db.exec("CREATE TRIGGER tr_stuck_state BEFORE UPDATE ON sync_state WHEN NEW.status = 'error' AND fail_busy2() = 1 BEGIN SELECT 1; END;");
    stuck.client.phone = { errors: [{ partition: "p9", code: 500 }], conversations: [phoneConv(1, [phoneMsg(1, "m1")])] };
    const s2 = await new RunAccountSyncUseCase(stuck.db, stuck.client, silentLogger, { delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0 }, { sleep: async () => {} }).run();
    assert.match(s2.phoneStoppedBecause ?? "", /điện thoại không gửi được 1 phần lịch sử/);
    assert.equal(s2.phoneConversations, 1, "the counts are the pull's, whatever the database let us write");
    assert.equal(one<{ status: string }>(stuck.db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "running", "left for the next start to close");
  });

  test("an error text with a secret in it is redacted once, and all four places that keep it are clean (N3)", async () => {
    const { db, client } = make();
    failOn(db, "secret", "NEW.msg_id = 'leak'", () => Object.assign(new Error("database or disk is full zpsid=SECRETVALUE123"), { errcode: 13 }));
    client.phone = { errors: [], conversations: [phoneConv(1, [phoneMsg(1, "m1")]), phoneConv(2, [phoneMsg(2, "leak")])] };
    const s = await runPhone(db, client);
    const kept = {
      stoppedBecause: s.phoneStoppedBecause ?? "",
      summaryErrors: s.errors.join("\n"),
      runError: one<{ error: string }>(db, "SELECT error FROM sync_runs WHERE command = 'sync'").error,
      stateLastError: one<{ last_error: string }>(db, "SELECT last_error FROM sync_state WHERE scope = 'phone_sync'").last_error,
    };
    for (const [place, text] of Object.entries(kept)) {
      assert.doesNotMatch(text, /SECRETVALUE123/, `${place} carries the secret`);
      assert.match(text, /zpsid=\[REDACTED\]/, `${place} keeps the redacted text`);
    }
  });

  test("a pull with no conversation and a failed part is an error too (F2)", async () => {
    const { db, client } = make();
    client.phone = { errors: [{ partition: "p0", code: 500 }], conversations: [] };
    const s = await runPhone(db, client);
    assert.match(s.phoneStoppedBecause ?? "", /điện thoại không gửi được 1 phần lịch sử/);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");
  });

  test("phone sync finishes as done with skipped note in sync_runs when no partition error occurred", async () => {
    const { db, client } = make();
    client.phone = { errors: [], conversations: [phoneConv(1, [phoneMsg(1, "bad-ts", Number.NaN), phoneMsg(1, "m1"), phoneMsg(1, "m2"), phoneMsg(1, "m3")])] };
    const s = await runPhone(db, client);
    assert.equal(s.phoneMessagesSkipped, 1);
    assert.equal(s.phoneStoppedBecause, null);
    const run = one<{ status: string; error: string }>(db, "SELECT status, error FROM sync_runs WHERE command = 'sync'");
    assert.equal(run.status, "done");
    assert.match(run.error, /bỏ qua 1 tin không lưu được/);
  });

  test("phone sync stops safely on a fault that is not one value's, recording phoneStoppedBecause and error state", async () => {
    const { db, client } = make();
    failOn(db, "disk_full", "NEW.msg_id = 'stop-here'", () => Object.assign(new Error("database or disk is full"), { errcode: 13 }));
    client.phone = {
      errors: [],
      conversations: [phoneConv(1, [phoneMsg(1, "m1")]), phoneConv(2, [phoneMsg(2, "m2")]), phoneConv(3, [phoneMsg(3, "stop-here")]), phoneConv(4, [phoneMsg(4, "m4")])],
    };
    const s = await runPhone(db, client);
    assert.equal(s.phoneConversations, 2);
    assert.equal(s.phoneConversationsReceived, 4);
    assert.equal(s.phoneStoppedBecause, "database or disk is full (đã lưu tin của 2/4 hội thoại điện thoại đã gửi)");
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 2, "conversations before the DB failure are kept");
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "error");
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");
  });

  test("running the pull again fills in the conversations a failed pull left out, with no duplicates (half-filled database)", async () => {
    const { db, client } = make();
    db.function("fail_disk_full", () => { throw Object.assign(new Error("database or disk is full"), { errcode: 13 }); });
    db.exec("CREATE TRIGGER tr_half_fill BEFORE INSERT ON messages WHEN NEW.msg_id = 'stop-here' BEGIN SELECT fail_disk_full(); END;");
    const conv = (n: number, id: string) => ({
      threadId: `70010000000000001${n}`, type: 0, lastTs: T0, lastMsgId: id, lastCliMsgId: `cli-${id}`, respondedByMe: false, partition: `p${n}`,
      messages: [
        { msgId: `${id}-a`, cliMsgId: `cli-${id}-a`, uidFrom: `70010000000000001${n}`, ts: T0, msgType: 1, status: 4, content: `text-${id}-a` },
        { msgId: id, cliMsgId: `cli-${id}`, uidFrom: `70010000000000001${n}`, ts: T0 + 1, msgType: 1, status: 4, content: `text-${id}` },
      ],
    });
    client.phone = { errors: [], conversations: [conv(1, "m1"), conv(2, "m2"), conv(3, "stop-here"), conv(4, "m4")] };
    const opts = { delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0 };
    const first = await new RunAccountSyncUseCase(db, client, silentLogger, opts, { sleep: async () => {}, now: tickingClock() }).run();
    // the failure leaves the database as the owner found it: the first conversations stored, the rest missing
    assert.equal(first.phoneConversations, 2);
    assert.notEqual(first.phoneStoppedBecause, null);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 4);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "error");

    db.exec("DROP TRIGGER tr_half_fill");
    const second = await new RunAccountSyncUseCase(db, client, silentLogger, opts, { sleep: async () => {}, now: tickingClock() }).run();
    assert.equal(second.phoneStoppedBecause, null);
    assert.equal(second.phoneConversations, 4);
    assert.equal(second.ingest.messagesInserted, 4, "only the missing conversations' messages are new");
    assert.equal(second.ingest.messagesUpdated, 0, "what was stored before is left as it was");
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 8);
    assert.equal(one<{ n: number }>(db, "SELECT COUNT(DISTINCT msg_id) AS n FROM messages").n, 8, "no message is stored twice");
    assert.equal(count(db, "conversations", "thread_type = 'user'"), 4);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "done");
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs ORDER BY id DESC LIMIT 1").status, "done");
  });

  test("the log names how many messages were skipped and why, never a message's text or id", async () => {
    const { db, client } = make();
    failOn(db, "log_fault", "NEW.msg_id = 'secret-id-777'", () => Object.assign(new Error("CHECK constraint failed: simulated"), { errcode: 275 }));
    client.phone = {
      errors: [],
      conversations: [{
        threadId: "7001000000000000041", type: 0, lastTs: T0, lastMsgId: "x", lastCliMsgId: "cli-x", respondedByMe: false, partition: "p1",
        messages: [
          { msgId: "secret-id-777", cliMsgId: "cli-777", uidFrom: "7001000000000000041", ts: T0, msgType: 1, status: 4, content: "mật khẩu ví là hoa-hồng-bí-mật" },
          { msgId: "fine-1", cliMsgId: "cli-1", uidFrom: "7001000000000000041", ts: Number.NaN, msgType: 1, status: 4, content: "tin có giờ hỏng hoa-hồng-bí-mật" },
          { msgId: "fine-2", cliMsgId: "cli-2", uidFrom: "7001000000000000041", ts: T0, msgType: 1, status: 4, content: "tin lành" },
          { msgId: "fine-3", cliMsgId: "cli-3", uidFrom: "7001000000000000041", ts: T0, msgType: 1, status: 4, content: "tin lành nữa" },
          { msgId: "fine-4", cliMsgId: "cli-4", uidFrom: "7001000000000000041", ts: T0, msgType: 1, status: 4, content: "tin lành nữa nữa" },
        ],
      }],
    };
    const lines: string[] = [];
    const log = { debug: (m: string) => lines.push(m), info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m), error: (m: string) => lines.push(m) };
    const s = await new RunAccountSyncUseCase(db, client, log, { delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0 }, { sleep: async () => {}, now: tickingClock() }).run();
    assert.equal(s.phoneMessagesSkipped, 2);
    const all = lines.join("\n");
    assert.match(all, /bỏ qua 1 tin không lưu được \(CHECK constraint failed: simulated\)/);
    assert.doesNotMatch(all, /hoa-hồng-bí-mật|mật khẩu|secret-id-777|fine-1|tin lành/);
    assert.doesNotMatch(JSON.stringify(s.errors), /hoa-hồng-bí-mật|secret-id-777/);
  });

  test("phone sync isolates single-row value faults and unusable timestamps, finishing as done when all partitions succeed", async () => {
    const { db, client } = make();
    // trigger a genuine CHECK constraint fault (errcode 275, SQLITE_CONSTRAINT_CHECK) for one message in conv 2
    db.exec(`
      CREATE TABLE _test_strict_check (v INTEGER NOT NULL CHECK (v >= 0)) STRICT;
      CREATE TRIGGER IF NOT EXISTS tr_test_row_fault
      BEFORE INSERT ON messages WHEN NEW.msg_id = 'bad-row'
      BEGIN
        INSERT INTO _test_strict_check VALUES (-1);
      END;
    `);
    const mkMsg = (id: string, ts: number = T0) => ({
      msgId: id, cliMsgId: `cli-${id}`, uidFrom: "7001000000000000011", ts, msgType: 1, status: 4, content: `text-${id}`,
    });
    const filler = Array.from({ length: 40 }, (_, i) => mkMsg(`ok-${i}`));
    client.phone = {
      errors: [],
      conversations: [
        { threadId: "7001000000000000011", type: 0, lastTs: T0, lastMsgId: "m1", lastCliMsgId: "cli-m1", respondedByMe: false, partition: "p1", messages: [mkMsg("m1"), ...filler] },
        { threadId: "7001000000000000012", type: 0, lastTs: T0, lastMsgId: "m2", lastCliMsgId: "cli-m2", respondedByMe: false, partition: "p2", messages: [mkMsg("bad-ts", 18446744073709552000), mkMsg("bad-row"), mkMsg("m2-ok")] },
        { threadId: "7001000000000000013", type: 0, lastTs: T0, lastMsgId: "m3", lastCliMsgId: "cli-m3", respondedByMe: false, partition: "p3", messages: [mkMsg("m3")] },
      ],
    };

    const s = await new RunAccountSyncUseCase(db, client, silentLogger, {
      delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0,
    }, { sleep: async () => {}, now: tickingClock() }).run();

    assert.equal(s.phoneConversations, 3);
    assert.equal(s.phoneConversationsReceived, 3);
    assert.equal(s.phoneMessagesSkipped, 2);
    assert.equal(s.phonePartsFailed, 0);
    assert.equal(s.phoneStoppedBecause, null);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 43);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "done");
    const run = one<{ status: string; error: string }>(db, "SELECT status, error FROM sync_runs WHERE command = 'sync'");
    assert.equal(run.status, "done");
    assert.match(run.error, /bỏ qua 2 tin không lưu được/);

    // idempotent re-run of the same stored conversations (0 new inserts) is never called too many not stored
    client.phone = {
      errors: [],
      conversations: [
        { threadId: "7001000000000000011", type: 0, lastTs: T0, lastMsgId: "m1", lastCliMsgId: "cli-m1", respondedByMe: false, partition: "p1", messages: [mkMsg("m1"), ...filler] },
      ],
    };
    const rerun = await new RunAccountSyncUseCase(db, client, silentLogger, {
      delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0,
    }, { sleep: async () => {}, now: tickingClock() }).run();
    assert.equal(rerun.phoneStoppedBecause, null);
    assert.equal(rerun.ingest.messagesInserted, 0);
  });

  test("phone sync treats partial history partition failures (phonePartsFailed > 0) as error while keeping received conversations (F2)", async () => {
    const { db, client } = make();
    const mkMsg = (id: string, ts: number = T0) => ({
      msgId: id, cliMsgId: `cli-${id}`, uidFrom: "7001000000000000021", ts, msgType: 1, status: 4, content: `text-${id}`,
    });
    client.phone = {
      errors: [{ partition: "p9", code: 500 }],
      conversations: [
        { threadId: "7001000000000000021", type: 0, lastTs: T0, lastMsgId: "m1", lastCliMsgId: "cli-m1", respondedByMe: false, partition: "p1", messages: [mkMsg("m1")] },
        { threadId: "7001000000000000022", type: 0, lastTs: T0, lastMsgId: "m2", lastCliMsgId: "cli-m2", respondedByMe: false, partition: "p2", messages: [mkMsg("m2")] },
      ],
    };
    const s = await new RunAccountSyncUseCase(db, client, silentLogger, {
      delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0,
    }, { sleep: async () => {}, now: tickingClock() }).run();
    assert.equal(s.phoneConversations, 2);
    assert.equal(s.phoneConversationsReceived, 2);
    assert.equal(s.phonePartsFailed, 1);
    assert.match(s.phoneStoppedBecause ?? "", /điện thoại không gửi được 1 phần lịch sử.*đã lưu tin của 2\/2 hội thoại/);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 2, "all received conversations are still saved");
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "error");
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");
  });

  test("phone sync stops on a TRIGGER fault, and refusals by real constraints are judged on the final totals, after everything storable is stored (F1)", async () => {
    const mkMsg = (id: string, ts: number = T0) => ({
      msgId: id, cliMsgId: `cli-${id}`, uidFrom: "7001000000000000041", ts, msgType: 1, status: 4, content: `text-${id}`,
    });

    // (a) SQLITE_CONSTRAINT_TRIGGER (1811) is not swallowed as a row fault
    const trig = make();
    trig.db.exec("CREATE TRIGGER tr_fail_1811 BEFORE INSERT ON messages WHEN NEW.msg_id = 'trig-stop' BEGIN SELECT RAISE(ABORT, 'trigger rejected'); END;");
    trig.client.phone = {
      errors: [],
      conversations: [
        { threadId: "7001000000000000041", type: 0, lastTs: T0, lastMsgId: "m1", lastCliMsgId: "cli-m1", respondedByMe: false, partition: "p1", messages: [mkMsg("m1")] },
        { threadId: "7001000000000000042", type: 0, lastTs: T0, lastMsgId: "trig-stop", lastCliMsgId: "cli-ts", respondedByMe: false, partition: "p2", messages: [mkMsg("trig-stop")] },
      ],
    };
    const sTrig = await new RunAccountSyncUseCase(trig.db, trig.client, silentLogger, {
      delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0,
    }, { sleep: async () => {}, now: tickingClock() }).run();
    assert.match(sTrig.phoneStoppedBecause ?? "", /trigger rejected/);
    assert.equal(one<{ status: string }>(trig.db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "error");
    assert.equal(one<{ status: string }>(trig.db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");

    // (b1) 100% of messages refused (3/3) -> an error, with nothing stored
    const allRefused = make();
    allRefused.db.exec(`
      CREATE TABLE _test_strict_dt (v INTEGER NOT NULL) STRICT;
      CREATE TRIGGER tr_all_refused BEFORE INSERT ON messages BEGIN INSERT INTO _test_strict_dt VALUES (1.5); END;
    `);
    allRefused.client.phone = {
      errors: [],
      conversations: [
        { threadId: "7001000000000000043", type: 0, lastTs: T0, lastMsgId: "a1", lastCliMsgId: "cli-a1", respondedByMe: false, partition: "p1", messages: [mkMsg("a1"), mkMsg("a2"), mkMsg("a3")] },
      ],
    };
    const sAll = await new RunAccountSyncUseCase(allRefused.db, allRefused.client, silentLogger, {
      delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0,
    }, { sleep: async () => {}, now: tickingClock() }).run();
    assert.equal(sAll.phoneConversations, 0);
    assert.equal(sAll.phoneMessagesSkipped, 3);
    assert.match(sAll.phoneStoppedBecause ?? "", /quá nhiều tin không lưu được \(3\/3 tin\)/);
    assert.equal(one<{ status: string }>(allRefused.db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");

    // (b2) 2 of the first 20 messages refused (v0.2.0 stopped here, at every re-run too): the later conversation is stored and the pull is done
    const ratio = make();
    ratio.db.exec(`
      CREATE TABLE _test_strict_nn (v TEXT NOT NULL) STRICT;
      CREATE TRIGGER tr_ratio_refused BEFORE INSERT ON messages WHEN NEW.msg_id LIKE 'bad-%' BEGIN INSERT INTO _test_strict_nn VALUES (NULL); END;
    `);
    ratio.client.phone = {
      errors: [],
      conversations: [
        {
          threadId: "7001000000000000044", type: 0, lastTs: T0, lastMsgId: "r1", lastCliMsgId: "cli-r1", respondedByMe: false, partition: "p1",
          messages: [...Array.from({ length: 18 }, (_, i) => mkMsg(`ok-${i}`)), mkMsg("bad-1"), mkMsg("bad-2")],
        },
        {
          threadId: "7001000000000000045", type: 0, lastTs: T0, lastMsgId: "r2", lastCliMsgId: "cli-r2", respondedByMe: false, partition: "p2",
          messages: [mkMsg("stored-too")],
        },
      ],
    };
    const sRatio = await new RunAccountSyncUseCase(ratio.db, ratio.client, silentLogger, {
      delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0,
    }, { sleep: async () => {}, now: tickingClock() }).run();
    assert.equal(sRatio.phoneStoppedBecause, null);
    assert.equal(sRatio.phoneMessagesSkipped, 2);
    assert.equal(sRatio.phoneConversations, 2);
    assert.equal(count(ratio.db, "messages", "msg_id = 'stored-too'"), 1);
    assert.equal(one<{ status: string }>(ratio.db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "done");

    // (b3) 20 conversations in a row with nothing storable: the one after them is stored, then the pull ends as an error
    const streak = make();
    streak.db.exec(`
      CREATE TABLE _test_strict_chk (v INTEGER CHECK (v > 0)) STRICT;
      CREATE TRIGGER tr_streak_refused BEFORE INSERT ON messages WHEN NEW.msg_id LIKE 'bad-%' BEGIN INSERT INTO _test_strict_chk VALUES (0); END;
    `);
    streak.client.phone = {
      errors: [],
      conversations: [
        ...Array.from({ length: 20 }, (_, i) => ({
          threadId: `70010000000000001${String(i).padStart(2, "0")}`, type: 0 as const, lastTs: T0, lastMsgId: `b-${i}`, lastCliMsgId: `cb-${i}`, respondedByMe: false, partition: "p1",
          messages: [mkMsg(`bad-${i}`)],
        })),
        { threadId: "7001000000000000199", type: 0, lastTs: T0, lastMsgId: "after", lastCliMsgId: "cli-after", respondedByMe: false, partition: "p2", messages: [mkMsg("after")] },
      ],
    };
    const sStreak = await new RunAccountSyncUseCase(streak.db, streak.client, silentLogger, {
      delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0,
    }, { sleep: async () => {}, now: tickingClock() }).run();
    assert.match(sStreak.phoneStoppedBecause ?? "", /quá nhiều tin không lưu được \(20\/21 tin/);
    assert.equal(sStreak.phoneConversations, 1);
    assert.equal(count(streak.db, "messages", "msg_id = 'after'"), 1);
    assert.equal(one<{ status: string }>(streak.db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");
  });

  test("phone sync checks abort signal between conversations while saving, keeping committed ones and ending stopped (F3)", async () => {
    const { db, client } = make();
    const ac = new AbortController();
    db.function("abort_after_conv2", () => { ac.abort(); return 1; });
    db.exec(`
      CREATE TRIGGER tr_abort_after_conv2
      AFTER INSERT ON messages WHEN NEW.msg_id = 'm2'
      BEGIN
        SELECT abort_after_conv2();
      END;
    `);
    const mkMsg = (id: string) => ({
      msgId: id, cliMsgId: `cli-${id}`, uidFrom: "7001000000000000051", ts: T0, msgType: 1, status: 4, content: `text-${id}`,
    });
    client.phone = {
      errors: [],
      conversations: [1, 2, 3, 4, 5].map((i) => ({
        threadId: `700100000000000005${i}`, type: 0 as const, lastTs: T0, lastMsgId: `m${i}`, lastCliMsgId: `cli-m${i}`, respondedByMe: false, partition: "p1", messages: [mkMsg(`m${i}`)],
      })),
    };

    await assert.rejects(
      () => new RunAccountSyncUseCase(db, client, silentLogger, {
        delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0,
      }, { sleep: async () => {}, now: tickingClock(), signal: ac.signal }).run(),
      (err: unknown) => err instanceof Error && err.name === "AccountSyncStoppedError" && /đã lưu tin của 2\/5 hội thoại/.test(err.message),
    );
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 2, "only conversations 1 and 2 committed before abort");
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "error");
    const run = one<{ status: string; summary_json: string }>(db, "SELECT status, summary_json FROM sync_runs WHERE command = 'sync'");
    assert.equal(run.status, "stopped");
    assert.equal((JSON.parse(run.summary_json) as { phoneConversations: number }).phoneConversations, 2);
  });
});
