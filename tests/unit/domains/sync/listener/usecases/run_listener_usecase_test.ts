import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { SaveAccountUseCase } from "../../../../../../src/domains/identity/account/index.ts";
import { ListenerBlockedError, RunListenerUseCase } from "../../../../../../src/domains/sync/listener/index.ts";
import { SyncRunRepository } from "../../../../../../src/domains/sync/sync_runs/index.ts";
import { SyncStateRepository } from "../../../../../../src/domains/sync/sync_state/index.ts";
import { FRIEND_B, friendAdd, GROUP_ID, groupEvent, MSG, reaction, undo, userMsg } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { count, memoryDb, one } from "../../../../../support/database_fixture.ts";
import { FakeZaloClient } from "../../../../../support/zalo_client_fake.ts";

const { createLogger, silentLogger } = LoggerAdapter;
const tick = () => new Promise<void>((r) => setImmediate(r));

type Deps = NonNullable<ConstructorParameters<typeof RunListenerUseCase>[4]>;

/** Timers are captured, never run by themselves; the stable timer is told apart by its delay (stableMs). */
function make(opts: ConstructorParameters<typeof RunListenerUseCase>[3] = {}, deps: Deps = {}) {
  const db = memoryDb();
  const client = new FakeZaloClient();
  const scheduled: Array<{ fn: () => void; ms: number }> = [];
  const lines: string[] = [];
  const stableMs = opts.stableMs ?? 60_000;
  const svc = new RunListenerUseCase(db, client, createLogger("info", (l) => lines.push(l)), opts, {
    random: () => 0.999999, ...deps,
    schedule: (fn, ms) => {
      scheduled.push({ fn, ms });
      return setTimeout(() => {}, 0);
    },
  });
  const reconnects = () => scheduled.filter((x) => x.ms !== stableMs);
  const stableTimers = () => scheduled.filter((x) => x.ms === stableMs);
  return { db, client, svc, scheduled, reconnects, stableTimers, lines, l: client.listener };
}

describe("RunListenerUseCase", () => {
  test("stores messages, attachments, reactions, undo, group and friend events in real time", async () => {
    const { db, svc, l } = make();
    const done = svc.run();
    await tick();
    assert.equal(l.started, 1);
    l.fire("message", MSG.text());
    l.fire("message", MSG.photo());
    l.fire("message", MSG.file());
    l.fire("message", MSG.groupText());
    l.fire("message", MSG.text()); // identical re-delivery: not counted as an update (D5)
    l.fire("reaction", reaction("9100000000001", ["8000000000001"]));
    l.fire("undo", undo("9200000000001", "8000000000004", "c8000000000004"));
    l.fire("group_event", groupEvent("join", [{ id: FRIEND_B, dName: "Trần Thị Bích" }]));
    l.fire("friend_event", friendAdd("7001000000000000777"));
    svc.stop("signal");
    const s = await done;
    assert.equal(s.stopReason, "signal");
    assert.equal(count(db, "messages", "source = 'listen'"), 4);
    assert.equal(count(db, "attachments"), 2);
    assert.equal(count(db, "reactions", "message_id IS NOT NULL"), 1);
    assert.equal(one<{ is_deleted: number }>(db, "SELECT is_deleted FROM messages WHERE msg_id = '8000000000004'").is_deleted, 1);
    assert.equal(count(db, "zalo_events"), 2);
    assert.equal(count(db, "users", "zalo_uid = '7001000000000000777' AND is_friend = 1"), 1);
    assert.equal(count(db, "group_members gm JOIN chat_groups g ON g.id = gm.group_id", "g.zalo_group_id = ?", GROUP_ID), 1);
    assert.deepEqual({ ...s.ingest }, { messagesInserted: 4, messagesUpdated: 0, edits: 0, reactions: 1, undos: 1, events: 2 });
    const run = one<{ command: string; status: string }>(db, "SELECT command, status FROM sync_runs");
    assert.deepEqual({ ...run }, { command: "listen", status: "stopped" });
    assert.equal(l.stopped, 1);
    assert.equal(l.listenerCount("message"), 0, "handlers detached");
  });

  test("a bad payload is logged and does not kill the listener", async () => {
    const { db, svc, l } = make();
    const done = svc.run();
    await tick();
    const broken = MSG.text();
    (broken as unknown as { data: unknown }).data = null;
    l.fire("message", broken);
    l.fire("message", userMsg("8000000000077", { content: "vẫn chạy" }));
    svc.stop();
    const s = await done;
    assert.equal(s.handlerErrors, 1);
    assert.equal(count(db, "messages"), 1);
  });

  test("reconnects with exponential backoff after zca-js gives up, then stops after the limit of failures in a row (gave_up reachable)", async () => {
    const { svc, l, reconnects } = make({ reconnectBaseMs: 1000, maxReconnects: 2 });
    const done = svc.run();
    await tick();
    l.failConnect = true;
    l.drop(1006);
    assert.equal(reconnects().length, 1);
    assert.equal(reconnects()[0]?.ms, 1000);
    reconnects()[0]?.fn();
    await tick();
    assert.equal(l.started, 2);
    assert.equal(reconnects()[1]?.ms, 2000, "backoff doubles while reconnects keep failing");
    reconnects()[1]?.fn();
    await tick();
    const s = await done;
    assert.equal(s.stopReason, "gave_up");
    assert.equal(s.reconnects, 2);
    assert.equal(s.connects, 1);
  });

  test("the backoff is capped and jittered: 50–100 % of the step, never above reconnectMaxMs", async () => {
    for (const [random, want] of [[0.999999, [1000, 2000, 3000, 3000]], [0, [500, 1000, 1500, 1500]]] as const) {
      const { svc, l, reconnects } = make({ reconnectBaseMs: 1000, reconnectMaxMs: 3000, maxReconnects: 10 }, { random: () => random });
      const done = svc.run();
      await tick();
      l.failConnect = true;
      l.drop(1006);
      for (let i = 0; i < 3; i++) {
        reconnects()[i]?.fn();
        await tick();
      }
      assert.deepEqual(reconnects().map((r) => r.ms), want);
      svc.stop("signal");
      await done;
    }
  });

  test("connects that Zalo drops at once never reset the count: the backoff escalates to the cap, one listener_kicked incident, no give-up", async () => {
    const lost: string[] = [];
    const { svc, l, reconnects, lines } = make({ reconnectBaseMs: 1000, reconnectMaxMs: 8000, maxReconnects: 2 }, { onSessionLost: (r) => lost.push(r) });
    const done = svc.run();
    await tick();
    l.dropRightAfterConnect = 1006; // every reconnect opens, then Zalo closes it within milliseconds
    l.drop(1006); // the first connection was up 0 ms too (fake clock)
    for (let i = 0; i < 7; i++) {
      reconnects()[i]?.fn();
      await tick();
    }
    assert.deepEqual(reconnects().map((r) => r.ms), [1000, 2000, 4000, 8000, 8000, 8000, 8000, 8000], "never back to the base delay");
    assert.deepEqual(lost, ["listener_kicked"], "reported once, at the third 1006 right after connecting");
    assert.equal(svc.ownsListener(), true, "past maxReconnects and still retrying: exiting would only make launchd log in again");
    assert.equal(lines.filter((x) => /Listener bị một phiên Zalo khác chiếm/.test(x)).length, 1);
    assert.ok(lines.some((x) => /Đóng phiên Zalo Web đó/.test(x)), "the log tells the owner what to do");
    assert.ok(!lines.some((x) => /lần 1\/2\)/.test(x) && /kết nối lại sau 8s/.test(x)));
    svc.stop("signal");
    assert.equal((await done).stopReason, "signal");
  });

  test("a connection that stays up stableMs resets the count and the backoff; a shorter one does not (review #4, listener kicked)", async () => {
    const clock = { t: 1_000_000 };
    const stable: number[] = [];
    const { svc, l, reconnects, stableTimers } = make({ reconnectBaseMs: 1000, maxReconnects: 5, stableMs: 60_000 },
      { now: () => clock.t, onListenerStable: () => stable.push(clock.t) });
    const done = svc.run();
    await tick();
    // up 10 s each: not an immediate drop, not stable either → failures add up
    for (let i = 0; i < 2; i++) {
      clock.t += 10_000;
      l.drop(1006);
      reconnects()[i]?.fn();
      await tick();
    }
    assert.deepEqual(reconnects().map((r) => r.ms), [1000, 2000]);
    // this connection stays up: the stable timer fires
    clock.t += 60_000;
    stableTimers().at(-1)?.fn();
    assert.deepEqual(stable, [clock.t]);
    clock.t += 5_000;
    l.drop(1006);
    assert.equal(reconnects()[2]?.ms, 1000, "back to the base delay after a stable connection");
    reconnects()[2]?.fn();
    await tick();
    // the timer did not run (busy loop, sleeping Mac) but the connection lasted stableMs: same reset
    clock.t += 61_000;
    l.drop(1006);
    assert.equal(reconnects()[3]?.ms, 1000);
    assert.equal(stable.length, 2);
    svc.stop("signal");
    assert.equal((await done).stopReason, "signal");
  });

  test("code 3003 KICKOUT_BY_WORKER raises listener_kicked at once, whether zca-js retries it or gives up, and the listener keeps retrying", async () => {
    const lost: string[] = [];
    const { svc, l, reconnects, lines } = make({ reconnectBaseMs: 1000, maxReconnects: 1 }, { onSessionLost: (r) => lost.push(r) });
    const done = svc.run();
    await tick();
    // the 2026-12-10 log: 3003 arrives as 'disconnected', zca-js reconnects by itself, then every connect dies with 1006
    l.dropRightAfterConnect = 1006;
    l.dropAndRetry(3003, "KICKOUT_BY_WORKER");
    await tick();
    assert.deepEqual(lost, ["listener_kicked"]);
    assert.ok(lines.some((x) => /code 3003: KICKOUT_BY_WORKER/.test(x)));
    for (let i = 0; i < 3; i++) {
      reconnects()[i]?.fn();
      await tick();
    }
    // a reconnect that Zalo lets through, then zca-js stops retrying 3003 itself and emits 'closed' 3003
    l.dropRightAfterConnect = null;
    reconnects()[3]?.fn();
    await tick();
    l.drop(3003, "KICKOUT_BY_WORKER");
    assert.deepEqual(lost, ["listener_kicked"], "still one incident for the spell");
    assert.equal(svc.ownsListener(), true, "3003 no longer ends the run");
    assert.equal(reconnects().length, 5);
    svc.stop("signal");
    assert.equal((await done).stopReason, "signal");
  });

  test("the listener's connect and disconnect are kept in sync_state 'listen', for status to read (QA F4)", async () => {
    const { db, svc, l } = make();
    const listen = () => new SyncStateRepository(db).get<{ connectedAt: number | null }>(new SaveAccountUseCase(db).ensureAccount(new FakeZaloClient().ownId), "listen");
    const done = svc.run();
    await tick();
    assert.equal(listen()?.status, "running");
    assert.equal(typeof listen()?.checkpoint?.connectedAt, "number", "connected");
    l.dropAndRetry(1006, "");
    await tick();
    assert.equal(typeof listen()?.checkpoint?.connectedAt, "number", "zca-js reconnected at once");
    l.fire("disconnected", 1006, "");
    assert.equal(listen()?.checkpoint?.connectedAt, null, "a disconnect clears it");
    svc.stop("signal");
    await done;
    assert.notEqual(listen()?.status, "running", "stopped: not connected");
  });

  test("recovery: once the other session is closed a stable connection ends the kicked spell; a later kick is reported again", async () => {
    const clock = { t: 0 };
    const seen: string[] = [];
    const { svc, l, reconnects, stableTimers } = make({ reconnectBaseMs: 1000, maxReconnects: 3, stableMs: 60_000 }, {
      now: () => clock.t, onConnected: () => seen.push("connected"), onListenerStable: () => seen.push("stable"), onSessionLost: (r) => seen.push(r),
    });
    const done = svc.run();
    await tick();
    l.dropAndRetry(3003, "KICKOUT_BY_WORKER");
    await tick();
    clock.t += 60_000;
    stableTimers().at(-1)?.fn(); // the other Zalo Web was closed: this connection stays
    assert.deepEqual(seen, ["connected", "listener_kicked", "connected", "stable"]);
    clock.t += 1_000;
    l.dropAndRetry(3003, "KICKOUT_BY_WORKER");
    await tick();
    assert.deepEqual(seen.slice(4), ["listener_kicked", "connected"], "a new spell is a new incident");
    assert.equal(reconnects().length, 0, "zca-js handled those reconnects itself");
    svc.stop("signal");
    await done;
  });

  test("a kicked spell ends when reconnects stop reaching 'connected': after max_reconnects such closes the normal limit gives up (review finding 1)", async () => {
    const lost: string[] = [];
    const { svc, l, reconnects, lines } = make({ reconnectBaseMs: 1000, reconnectMaxMs: 8000, maxReconnects: 3 }, { onSessionLost: (r) => lost.push(r) });
    const done = svc.run();
    await tick();
    l.dropRightAfterConnect = 1006;
    l.dropAndRetry(3003, "KICKOUT_BY_WORKER");
    await tick();
    for (let i = 0; i < 4; i++) {
      reconnects()[i]?.fn();
      await tick();
    }
    assert.deepEqual(lost, ["listener_kicked"]);
    assert.equal(svc.ownsListener(), true, "connects still open: the other Zalo Web, past max_reconnects and still retrying");
    // the session dies: the socket no longer opens at all
    l.dropRightAfterConnect = null;
    l.failConnect = true;
    for (let i = 4; i < 7; i++) {
      reconnects()[i]?.fn();
      await tick();
    }
    const s = await done;
    assert.equal(s.stopReason, "gave_up", "exit 3: launchd logs in again, and a dead session becomes exit 2 + login_failed");
    assert.equal(lines.filter((x) => /3 lần liền không mở được kết nối: không còn coi là bị phiên khác chiếm/.test(x)).length, 1);
  });

  test("not a kick: 1006 drops spread over more than 2 min, or quick drops with another code, go through the normal backoff and limit (review finding 3)", async () => {
    // 1006 right after connecting, but the next reconnects come later than the 2 min window
    {
      const clock = { t: 0 };
      const lost: string[] = [];
      const { svc, l, reconnects } = make({ reconnectBaseMs: 1000, maxReconnects: 10 }, { now: () => clock.t, onSessionLost: (r) => lost.push(r) });
      const done = svc.run();
      await tick();
      l.dropRightAfterConnect = 1006;
      l.drop(1006);
      for (let i = 0; i < 4; i++) {
        clock.t += 70_000;
        reconnects()[i]?.fn();
        await tick();
      }
      assert.deepEqual(lost, [], "never 3 inside 2 min");
      svc.stop("signal");
      await done;
    }
    // a flapping network (Wi-Fi handover, wake from sleep) closes with other codes, however quickly
    {
      const lost: string[] = [];
      const { svc, l, reconnects, lines } = make({ reconnectBaseMs: 1000, maxReconnects: 3 }, { onSessionLost: (r) => lost.push(r) });
      const done = svc.run();
      await tick();
      l.dropRightAfterConnect = 1001;
      l.drop(1001);
      for (let i = 0; i < 3; i++) {
        reconnects()[i]?.fn();
        await tick();
      }
      const s = await done;
      assert.equal(s.stopReason, "gave_up", "max_reconnects applies: no false kicked spell lifts it");
      assert.deepEqual(lost, []);
      assert.ok(!lines.some((x) => /phiên Zalo khác chiếm/.test(x)), "no 'close Zalo Web' alert");
    }
  });

  test("a reconnect that lands after stop() is closed again (review #6)", async () => {
    const { svc, l } = make();
    const done = svc.run();
    await tick();
    svc.stop("signal");
    await done;
    assert.equal(l.stopped, 1);
    // zca-js retryOnClose timer fires after stop(): the socket reconnects
    l.start();
    await tick();
    assert.equal(l.stopped, 2, "guard stopped the stray connection");
    assert.equal(l.running, false);
  });

  test("listen run records its pid and refreshes a heartbeat (review #7)", async () => {
    const { db, svc } = make({ heartbeatMs: 5 });
    const done = svc.run();
    const first = one<{ pid: number; heartbeat_at: number }>(db, "SELECT pid, heartbeat_at FROM sync_runs");
    assert.equal(first.pid, process.pid);
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(one<{ heartbeat_at: number }>(db, "SELECT heartbeat_at FROM sync_runs").heartbeat_at > first.heartbeat_at);
    svc.stop("signal");
    await done;
  });

  test("a heartbeat write that fails (SQLITE_BUSY) is logged, redacted, and listen keeps running (round 2 #1)", async (t) => {
    const lines: string[] = [];
    const db = memoryDb();
    const client = new FakeZaloClient();
    const svc = new RunListenerUseCase(db, client, createLogger("info", (l) => lines.push(l)), { heartbeatMs: 5 });
    let calls = 0;
    t.mock.method(SyncRunRepository.prototype, "heartbeat", () => {
      calls++;
      throw Object.assign(new Error("database is locked (zpw_sek=SECRET-COOKIE)"), { errcode: 5 });
    });
    const done = svc.run();
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(calls >= 2, "heartbeat kept firing after a failure");
    client.listener.fire("message", MSG.text());
    assert.equal(count(db, "messages"), 1, "listener still ingesting");
    svc.stop("signal");
    assert.equal((await done).stopReason, "signal");
    const warn = lines.filter((l) => /heartbeat/.test(l));
    assert.ok(warn.length >= 2 && warn.every((l) => / WARN /.test(l)));
    assert.ok(!lines.join("\n").includes("SECRET-COOKIE"), "warning is redacted");
  });

  test("listen is refused while a live `sync --phone-sync` run exists; stale or plain sync runs do not block (round 2 #4)", async () => {
    const db = memoryDb();
    const client = new FakeZaloClient();
    const acc = new SaveAccountUseCase(db).ensureAccount(client.ownId);
    const runs = new SyncRunRepository(db);
    // a plain sync (no phone sync) never blocks listen
    const plain = runs.startRun(acc, "sync", 777, false);
    const ok = new RunListenerUseCase(db, client, silentLogger, {}, { isAlive: () => true });
    const okRun = ok.run();
    await tick();
    ok.stop("signal");
    await okRun;
    runs.finishRun(plain, "done", {});
    // live phone sync → refused before anything starts
    const started = client.listener.started;
    runs.startRun(acc, "sync", 4242, true);
    const blocked = new RunListenerUseCase(db, client, silentLogger, {}, { isAlive: () => true });
    await assert.rejects(() => blocked.run(), (err: Error) => err instanceof ListenerBlockedError && /4242/.test(err.message) && /phone-sync/.test(err.message));
    assert.equal(client.listener.started, started, "no listener started");
    assert.equal(count(db, "sync_runs", "command = 'listen'"), 1, "no listen run recorded");
    // the phone-sync process is gone → its row is stale, listen runs
    const after = new RunListenerUseCase(db, client, silentLogger, {}, { isAlive: () => false });
    const run = after.run();
    await tick();
    after.stop("signal");
    assert.equal((await run).stopReason, "signal");
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE phone_sync = 1").status, "error");
  });

  test("duplicate connection (another Zalo Web tab) stops without reconnecting", async () => {
    const { db, svc, l, reconnects } = make();
    const done = svc.run();
    await tick();
    l.drop(3000);
    const s = await done;
    assert.equal(s.stopReason, "duplicate_connection");
    assert.equal(reconnects().length, 0);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs").status, "error");
  });

  test("--catch-up asks for messages newer than the newest stored one", async () => {
    const { svc, l } = make({ catchUp: true });
    const done = svc.run();
    await tick();
    assert.deepEqual(l.oldMessageRequests, [{ threadType: 0, lastMsgId: null }, { threadType: 1, lastMsgId: null }]);
    l.fire("message", MSG.text());
    l.fire("old_messages", [MSG.selfText(), MSG.sticker()], 0);
    svc.stop();
    const s = await done;
    assert.equal(s.ingest.messagesInserted, 3);
  });

  test("readyForMs counts from the cipher key of the current connection, by the listener's clock; null before it and after a drop (Cloud review waits on it)", async () => {
    let t = 1_000_000;
    const { svc, l } = make({ catchUp: true }, { now: () => t });
    l.sendCipherKey = false;
    const done = svc.run();
    await tick();
    assert.equal(svc.readyForMs(), null, "connected without the key");
    l.fire("cipher_key", "k");
    t += 7_000;
    assert.equal(svc.readyForMs(), 7_000);
    l.fire("disconnected", 1006, "");
    assert.equal(svc.readyForMs(), null, "down");
    svc.stop();
    await done;
  });

  test("catch-up waits for cipher_key, not just 'connected', and requestCatchUp is refused until then (review plausible 1)", async () => {
    const { svc, l } = make({ catchUp: true });
    l.sendCipherKey = false;
    const done = svc.run();
    await tick();
    assert.equal(l.started, 1);
    assert.deepEqual(l.oldMessageRequests, [], "connected without the key: requestOldMessages would be dropped by zca-js");
    assert.equal(svc.isReady(), false);
    assert.equal(svc.requestCatchUp(), false);
    l.fire("cipher_key", "k");
    assert.equal(svc.isReady(), true);
    assert.equal(l.oldMessageRequests.length, 2);
    assert.equal(svc.requestCatchUp(), true);
    l.fire("disconnected", 1006, "");
    assert.equal(svc.isReady(), false, "not ready while reconnecting");
    svc.stop();
    await done;
  });

  test("lifecycle and new-message hooks: connected, session lost on 3000 (once, before stopping), new messages after commit", async () => {
    const db = memoryDb();
    const client = new FakeZaloClient();
    const seen: string[] = [];
    const fresh: number[] = [];
    const svc = new RunListenerUseCase(db, client, silentLogger, {}, {
      onConnected: () => seen.push("connected"),
      onSessionLost: (r) => seen.push(`lost:${r}`),
      onNewMessages: (list) => fresh.push(...list.map((m) => m.messageId)),
    });
    const done = svc.run();
    await tick();
    client.listener.fire("message", MSG.text());
    client.listener.fire("message", MSG.text()); // re-delivery: not new
    client.listener.drop(3000);
    const s = await done;
    assert.equal(s.stopReason, "duplicate_connection");
    assert.deepEqual(seen, ["connected", "lost:duplicate_connection"]);
    assert.equal(fresh.length, 1);
  });

  test("a throwing session-lost hook is logged and counted; the kicked listener keeps running, a 3000 still stops cleanly", async () => {
    const db = memoryDb();
    const client = new FakeZaloClient();
    const lines: string[] = [];
    const svc = new RunListenerUseCase(db, client, createLogger("debug", (l) => lines.push(l)), {}, {
      onSessionLost: () => { throw new Error("boom"); },
      schedule: () => setTimeout(() => {}, 0),
    });
    const done = svc.run();
    await tick();
    client.listener.drop(3003);
    assert.equal(svc.ownsListener(), true);
    assert.ok(lines.some((l) => /trang cấu hình \(npx github:vinhmdev\/zano-relay web\)/.test(l)));
    client.listener.drop(3000);
    const s = await done;
    assert.equal(s.stopReason, "duplicate_connection");
    assert.equal(s.handlerErrors, 2);
  });
});
