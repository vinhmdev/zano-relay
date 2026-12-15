import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { SaveAccountUseCase } from "../../../../../../src/domains/identity/account/index.ts";
import { AccountSyncBusyError, AccountSyncPhoneSyncBlockedError, type GroupHistoryCheckpoint } from "../../../../../../src/domains/sync/account_sync/models/account_sync_summary_model.ts";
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

    // idempotent re-run of the same stored conversations (0 new inserts) never trips the circuit breaker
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
    assert.match(s.phoneStoppedBecause ?? "", /điện thoại không gửi được 1 phần lịch sử.*đã lưu 2\/2 hội thoại/);
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 2, "all received conversations are still saved");
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "error");
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");
  });

  test("phone sync stops on TRIGGER/FK/UNIQUE faults and on circuit-breaker thresholds, never finishing as done (F1)", async () => {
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

    // (b1) 100% of messages refused (3/3) -> trips circuit breaker even below 20 messages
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
    assert.match(sAll.phoneStoppedBecause ?? "", /quá nhiều tin không lưu được \(3\/3\)/);
    assert.equal(one<{ status: string }>(allRefused.db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");

    // (b2) > 5% skipped with >= 20 messages (2/20 = 10%) stops mid-pull before later conversations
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
          messages: [mkMsg("should-not-run")],
        },
      ],
    };
    const sRatio = await new RunAccountSyncUseCase(ratio.db, ratio.client, silentLogger, {
      delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0,
    }, { sleep: async () => {}, now: tickingClock() }).run();
    assert.match(sRatio.phoneStoppedBecause ?? "", /quá nhiều tin không lưu được \(2\/20\)/);
    assert.equal(sRatio.phoneConversations, 1, "stopped before conv 2");
    assert.equal(one<{ status: string }>(ratio.db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");

    // (b3) 20 consecutive non-empty conversations with 0 stored messages stops at conv 20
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
    assert.match(sStreak.phoneStoppedBecause ?? "", /quá nhiều tin không lưu được \(20\/20\)/);
    assert.equal(sStreak.phoneConversations, 0);
    assert.equal(count(streak.db, "messages", "msg_id = 'after'"), 0);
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
      (err: unknown) => err instanceof Error && err.name === "AccountSyncStoppedError" && /đã lưu 2\/5 hội thoại/.test(err.message),
    );
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 2, "only conversations 1 and 2 committed before abort");
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "error");
    const run = one<{ status: string; summary_json: string }>(db, "SELECT status, summary_json FROM sync_runs WHERE command = 'sync'");
    assert.equal(run.status, "stopped");
    assert.equal((JSON.parse(run.summary_json) as { phoneConversations: number }).phoneConversations, 2);
  });

  test("phone sync stops safely on non-row fault or all-failed partitions, recording phoneStoppedBecause and error state", async () => {
    const { db, client } = make();
    db.function("fail_disk_full", () => { throw Object.assign(new Error("database or disk is full"), { errcode: 13 }); });
    db.exec(`
      CREATE TRIGGER tr_test_non_row_fault
      BEFORE INSERT ON messages WHEN NEW.msg_id = 'stop-here'
      BEGIN
        SELECT fail_disk_full();
      END;
    `);
    const mkMsg = (id: string) => ({
      msgId: id, cliMsgId: `cli-${id}`, uidFrom: "7001000000000000031", ts: T0, msgType: 1, status: 4, content: `text-${id}`,
    });
    client.phone = {
      errors: [],
      conversations: [
        { threadId: "7001000000000000031", type: 0, lastTs: T0, lastMsgId: "m1", lastCliMsgId: "cli-m1", respondedByMe: false, partition: "p1", messages: [mkMsg("m1")] },
        { threadId: "7001000000000000032", type: 0, lastTs: T0, lastMsgId: "m2", lastCliMsgId: "cli-m2", respondedByMe: false, partition: "p2", messages: [mkMsg("m2")] },
        { threadId: "7001000000000000033", type: 0, lastTs: T0, lastMsgId: "stop-here", lastCliMsgId: "cli-m3", respondedByMe: false, partition: "p3", messages: [mkMsg("stop-here")] },
        { threadId: "7001000000000000034", type: 0, lastTs: T0, lastMsgId: "m4", lastCliMsgId: "cli-m4", respondedByMe: false, partition: "p4", messages: [mkMsg("m4")] },
      ],
    };

    const s = await new RunAccountSyncUseCase(db, client, silentLogger, {
      delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0,
    }, { sleep: async () => {}, now: tickingClock() }).run();

    assert.equal(s.phoneConversations, 2);
    assert.equal(s.phoneConversationsReceived, 4);
    assert.equal(s.phoneStoppedBecause, "database or disk is full (đã lưu 2/4 hội thoại điện thoại đã gửi)");
    assert.equal(count(db, "messages", "source = 'phone_sync'"), 2, "conversations before the DB failure are kept");
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_state WHERE scope = 'phone_sync'").status, "error");
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");

    // 0 conversations with partition errors also stops as an error (never "done")
    const empty = make();
    empty.client.phone = { errors: [{ partition: "p0", code: 500 }], conversations: [] };
    const s2 = await new RunAccountSyncUseCase(empty.db, empty.client, silentLogger, {
      delayMs: 1, contacts: false, groups: false, groupHistory: false, phoneSince: 0,
    }, { sleep: async () => {}, now: tickingClock() }).run();
    assert.match(s2.phoneStoppedBecause ?? "", /điện thoại không gửi được lịch sử/);
    assert.equal(one<{ status: string }>(empty.db, "SELECT status FROM sync_runs WHERE command = 'sync'").status, "error");
  });
});
