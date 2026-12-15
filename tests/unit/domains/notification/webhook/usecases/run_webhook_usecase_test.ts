import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseAdapter, type Db } from "../../../../../../src/core/database/database_adapter.ts";
import { MigrationAdapter } from "../../../../../../src/core/database/migration_adapter.ts";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { ContactMapper } from "../../../../../../src/domains/directory/contacts/index.ts";
import { SaveAccountUseCase } from "../../../../../../src/domains/identity/account/index.ts";
import { MessageMapper } from "../../../../../../src/domains/messaging/messages/index.ts";
import { CloudThreadRepository } from "../../../../../../src/domains/messaging/outbound/index.ts";
import type { NotifySettings } from "../../../../../../src/domains/notification/webhook/models/notify_settings_model.ts";
import { ManagePingTargetsUseCase } from "../../../../../../src/domains/notification/webhook/usecases/manage_ping_targets_usecase.ts";
import { GetWebhookStatusUseCase } from "../../../../../../src/domains/notification/webhook/usecases/get_webhook_status_usecase.ts";
import { RunWebhookUseCase, type WebhookRunDeps } from "../../../../../../src/domains/notification/webhook/usecases/run_webhook_usecase.ts";
import type { FetchLike } from "../../../../../../src/domains/notification/webhook/adapters/webhook_http_adapter.ts";
import { IngestPayloadUseCase } from "../../../../../../src/domains/sync/ingest/index.ts";
import { FRIEND_A, FRIEND_B, GROUP_ID, groupMsg, OWN_ID, SELF_PROFILE, T0, userMsg } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { count, memoryDb, one, tempDir } from "../../../../../support/database_fixture.ts";
import { setPolicy } from "../../../../../support/send_policy_fixture.ts";
import { closedPort, startWebhookServer, WEBHOOK_SECRET_PATH, type WebhookServer } from "../../../../../support/webhook_server_fixture.ts";

/** Every log line of every test in this file; none may contain the URL's secret path. */
const allLogs: string[] = [];
after(() => {
  const leaked = allLogs.filter((l) => l.includes(WEBHOOK_SECRET_PATH) || l.includes("S3CRET"));
  assert.deepEqual(leaked, [], "the webhook URL never reaches a log line");
});

type ZaloMsg = Parameters<typeof MessageMapper.fromZaloMessage>[0];

/** Each setup gets its own webhook_targets.json; the first start imports `url` into it. */
const targetsDir = tempDir();
let setups = 0;
after(() => targetsDir.cleanup());

function setup(url: string, over: Partial<NotifySettings> = {}, dbIn?: Db, deps: WebhookRunDeps = {}, instance = "default") {
  const db = dbIn ?? memoryDb();
  const clock = { t: T0 + 3_600_000 };
  const now = () => clock.t;
  // waits between session_lost attempts move the fake clock instead of real time
  const sleeps: number[] = [];
  const sleep = (ms: number) => {
    sleeps.push(ms);
    clock.t += ms;
    return Promise.resolve();
  };
  const accountId = new SaveAccountUseCase(db, now).upsertAccount(ContactMapper.fromUser(SELF_PROFILE, "self"), true);
  const logs: string[] = [];
  const log = LoggerAdapter.createLogger("debug", (l) => {
    logs.push(l);
    allLogs.push(l);
  });
  const settings: NotifySettings = {
    targetsFile: path.join(targetsDir.dir, `targets-${++setups}.json`), webhookUrl: url, includeSelf: false, debounceMs: 20_000, maxWaitMs: 40_000, conversations: "all",
    timeoutMs: 2_000, maxAttempts: 20, maxAgeMs: 24 * 3_600_000, ...over,
  };
  const webhook = new RunWebhookUseCase(db, settings, instance, log, { now, random: () => 0.999999, pollMs: 5, sleep, ...deps });
  const ingest = new IngestPayloadUseCase(db, accountId, now, { onNewMessages: webhook.hooks.onNewMessages });
  const feed = (m: ZaloMsg, source: "listen" | "old_messages" | "cloud_history" = "listen") => ingest.message(MessageMapper.fromZaloMessage(m, source, OWN_ID));
  const feedBatch = (ms: ZaloMsg[], source: "listen" | "old_messages") => ingest.messagesBatch(ms.map((m) => MessageMapper.fromZaloMessage(m, source, OWN_ID)));
  const advance = (ms: number) => { clock.t += ms; };
  const delivery = (where = "1=1") => one<{ status: string; attempts: number; next_attempt_at: number; last_error: string | null; last_http_status: number | null; payload_json: string }>(
    db, `SELECT * FROM webhook_deliveries WHERE ${where} ORDER BY id DESC LIMIT 1`);
  return { db, clock, now, webhook, settings, feed, feedBatch, advance, logs, delivery, sleeps, accountId };
}

/** A pending zalo.messages row, as an earlier run would leave it. */
function pendingMessagesRow(db: Db, n: number, at: number): void {
  db.prepare(`INSERT INTO webhook_deliveries (delivery_id, target_id, event, payload_json, status, next_attempt_at, created_at, updated_at)
    VALUES (?, 'config', 'zalo.messages', '{}', 'pending', 0, ?, ?)`).run(`zalo.messages:0:${n}-${n}`, at, at);
}

/** fetch that fails like a down network `failures` times, then answers 200. */
function flakyFetch(failures: number): { fetch: FetchLike; calls: () => number } {
  let n = 0;
  return {
    calls: () => n,
    fetch: () => {
      n++;
      if (n <= failures) return Promise.reject(new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) }));
      return Promise.resolve(new Response(null, { status: 200 }));
    },
  };
}

const waitUntil = async (what: string, ok: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

const text = (id: number, offsetMs: number, from = FRIEND_A) => userMsg(String(8_000_000_100_000 + id), { uidFrom: from, content: `tin số ${id} bí mật`, ts: String(T0 + offsetMs) });
/** A group message that tags the owner: groups default to mention_only (ADR-0007 §6), so only such a message opens a batch. */
const groupText = (id: number, offsetMs: number) => groupMsg(String(8_000_000_200_000 + id), {
  uidFrom: FRIEND_B, content: `@Chủ nhóm ${id}`, ts: String(T0 + offsetMs), mentions: [{ uid: OWN_ID, pos: 0, len: 5, type: 0 }],
});
/** A group message without a tag of the owner (or with @All only, uid "-1"). */
const groupUntagged = (id: number, offsetMs: number, isAll = false) => groupMsg(String(8_000_000_250_000 + id), {
  uidFrom: FRIEND_B, content: isAll ? `@All nhóm ${id}` : `nhóm ${id}`, ts: String(T0 + offsetMs), ...(isAll ? { mentions: [{ uid: "-1", pos: 0, len: 4, type: 1 }] } : {}),
});

describe("debounce", () => {
  test("several messages in one conversation make one notification once the conversation is quiet for the window", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      s.feed(text(1, 1000));
      s.advance(5000);
      s.feed(text(2, 2000));
      s.advance(5000);
      s.feed(text(3, 3000));
      await s.webhook.tick();
      s.advance(19_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 0, "still inside the debounce window");
      s.advance(1000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 1);
      const r = srv.received[0];
      const b = r?.body ?? {};
      assert.equal(b.event, "zalo.messages");
      assert.equal(b.new_message_count, 3);
      assert.equal(b.conversation_type, "user");
      assert.equal(b.zalo_thread_id, FRIEND_A);
      assert.equal(b.conversation_name, "Nguyễn Văn Đạt");
      assert.equal(b.subject, `zalo:conversation:${String(b.conversation_id)}`);
      assert.equal(b.delivery_id, `zalo.messages:${String(b.conversation_id)}:${String(b.first_message_id)}-${String(b.last_message_id)}`);
      assert.equal((b.last_sent_at as { epoch_ms: number }).epoch_ms, T0 + 3000);
      assert.equal(b.mentions_self, false);
      assert.doesNotMatch(r?.raw ?? "", /bí mật|tin số/, "never message content");
      assert.equal(r?.headers["content-type"], "application/json");
      assert.equal(r?.headers["x-zano-relay-delivery"], b.delivery_id);
      // ADR-0005: the source instance and account, in the body (appended after the existing fields) and the headers
      assert.equal(b.instance, "default");
      assert.equal(b.account_zalo_uid, OWN_ID);
      assert.deepEqual(Object.keys(b).slice(-3), ["delivery_id", "instance", "account_zalo_uid"]);
      assert.equal(r?.headers["x-zano-relay-instance"], "default");
      assert.equal(r?.headers["x-zano-relay-account"], OWN_ID);
      assert.equal(r?.path, WEBHOOK_SECRET_PATH);
      assert.equal(s.delivery().status, "delivered");
      await s.webhook.tick();
      assert.equal(srv.received.length, 1, "nothing more to send");
    } finally {
      await srv.close();
    }
  });

  test("a chat that never goes quiet still notifies after the max wait (2 x the window)", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      for (let i = 0; i < 6; i++) {
        s.feed(text(i, i * 1000));
        await s.webhook.tick();
        if (srv.received.length > 0) break;
        s.advance(15_000);
      }
      // messages at 0, 15, 30 s; at 45 s the batch had waited 40 s → due on that pass, before the 4th message
      assert.equal(srv.received.length, 1);
      assert.equal(srv.received[0]?.body.new_message_count, 4);
      // the next message opens a new batch
      s.feed(text(10, 10_000));
      s.advance(20_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 2);
      assert.equal(srv.received[1]?.body.new_message_count, 1);
    } finally {
      await srv.close();
    }
  });

  test("two conversations are batched separately; a group @mention of the account sets mentions_self", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      s.feed(text(1, 1000));
      s.feed(groupMsg("8000000300001", { uidFrom: FRIEND_B, content: "@Chủ ơi", ts: String(T0 + 2000), mentions: [{ uid: OWN_ID, pos: 0, len: 4, type: 0 }] }));
      s.advance(21_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 2);
      const byType = Object.fromEntries(srv.received.map((r) => [String(r.body.conversation_type), r.body]));
      assert.equal(byType.group?.mentions_self, true);
      assert.equal(byType.user?.mentions_self, false);
      assert.equal(byType.group?.zalo_thread_id, GROUP_ID);
    } finally {
      await srv.close();
    }
  });
});

describe("which messages notify", () => {
  test("the account's own messages are skipped, unless include_self", async () => {
    const srv = await startWebhookServer();
    try {
      const self = (id: number) => userMsg(String(8_000_000_400_000 + id), { uidFrom: "0", idTo: FRIEND_A, content: "của tôi", ts: String(T0 + id) });
      const off = setup(srv.url);
      off.feed(self(1));
      off.advance(30_000);
      await off.webhook.tick();
      assert.equal(srv.received.length, 0);
      assert.equal(count(off.db, "notification_batches"), 0);

      const on = setup(srv.url, { includeSelf: true });
      on.feed(self(2));
      on.advance(30_000);
      await on.webhook.tick();
      assert.equal(srv.received.length, 1);
    } finally {
      await srv.close();
    }
  });

  test("conversations: a list of zalo_thread_ids limits notifications to them", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url, { conversations: [GROUP_ID] });
    try {
      s.feed(text(1, 1000));
      s.feed(groupText(1, 2000));
      s.advance(30_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 1);
      assert.equal(srv.received[0]?.body.zalo_thread_id, GROUP_ID);
    } finally {
      await srv.close();
    }
  });

  test("catch-up: only messages newer than the last notified one, coalesced (one notification, not one per message); cloud history never", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      s.feed(text(1, 10_000));
      s.advance(21_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 1, "live message notified; watermark is now T0+10s");

      // reconnect after an outage: the catch-up brings an older message (a gap) and 40 newer ones
      const caught = [text(2, 5_000), ...Array.from({ length: 40 }, (_, i) => text(100 + i, 20_000 + i * 1000))];
      s.feedBatch(caught, "old_messages");
      // the periodic sync pulls older group history: stored, never notified
      s.feed(groupText(1, 30_000), "cloud_history");
      s.advance(21_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 2, "one more notification for the whole catch-up");
      assert.equal(srv.received[1]?.body.new_message_count, 40, "the older gap message is not news");
      assert.equal(count(s.db, "messages"), 43);

      // a conversation never notified: catch-up messages newer than what was stored before them notify,
      // history older than max_age_hours does not
      s.feedBatch([groupText(2, -25 * 3_600_000)], "old_messages");
      s.advance(21_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 2);
    } finally {
      await srv.close();
    }
  });
});

describe("send modes (ADR-0007 §6, §8.1)", () => {
  const groupKey = (accountId: number) => ({ accountId, threadType: "group" as const, zaloThreadId: GROUP_ID });
  const userKey = (accountId: number, zaloThreadId = FRIEND_A) => ({ accountId, threadType: "user" as const, zaloThreadId });

  test("a mention_only group (the default): no batch from an untagged message or @All; a tag of the owner opens one that later messages join", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      s.feed(groupUntagged(1, 1000));
      s.feed(groupUntagged(2, 2000, true));
      s.advance(30_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 0, "@All is not a tag of the owner");
      assert.equal(count(s.db, "notification_batches", "pending_count > 0"), 0);
      s.feed(groupText(3, 40_000));
      s.feed(groupUntagged(4, 45_000));
      s.advance(30_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 1);
      const body = srv.received[0]?.body;
      assert.deepEqual([body?.new_message_count, body?.mentions_self, body?.send_mode, body?.group_trigger], [2, true, "draft_only", "mention_only"]);
    } finally {
      await srv.close();
    }
  });

  test("needs_answer: every group message pings; a 1-1 chat carries its mode and no group_trigger", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      setPolicy(s.db, groupKey(s.accountId), { mode: "auto_send", groupTrigger: "needs_answer" });
      s.feed(groupUntagged(1, 1000));
      s.feed(text(1, 1000));
      s.advance(30_000);
      await s.webhook.tick();
      const byType = Object.fromEntries(srv.received.map((r) => [String(r.body.conversation_type), r.body]));
      assert.deepEqual([byType.group?.send_mode, byType.group?.group_trigger], ["auto_send", "needs_answer"]);
      assert.deepEqual([byType.user?.send_mode, byType.user?.group_trigger], ["draft_only", null]);
    } finally {
      await srv.close();
    }
  });

  test("blocked and hidden from agents never ping, even with include_self", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url, { includeSelf: true });
    try {
      setPolicy(s.db, userKey(s.accountId), { mode: "blocked" });
      setPolicy(s.db, userKey(s.accountId, FRIEND_B), { isHiddenFromMcp: true });
      s.feed(text(1, 1000));
      s.feed(text(2, 1000, FRIEND_B));
      s.advance(30_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 0);
      assert.equal(count(s.db, "notification_batches", "pending_count > 0"), 0);
      assert.equal(count(s.db, "messages"), 2, "still archived");
    } finally {
      await srv.close();
    }
  });

  test("the linked \"Cloud của tôi\" never pings, even with include_self: it is hidden from agents (review round 5, N8)", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url, { includeSelf: true });
    try {
      new CloudThreadRepository(s.db).link(s.accountId, FRIEND_B, null, s.now());
      s.feed(text(1, 1000, FRIEND_B));
      s.feed(userMsg("8000000100002", { uidFrom: "0", idTo: FRIEND_B, content: "ok", ts: String(T0 + 1000) }));
      s.feed(text(3, 1000));
      s.advance(30_000);
      await s.webhook.tick();
      assert.deepEqual(srv.received.map((r) => r.body.zalo_thread_id), [FRIEND_A], "only the other chat pings");
      assert.equal(count(s.db, "messages"), 3, "still archived");
    } finally {
      await srv.close();
    }
  });

  test("the mode is read again when a batch is due: a conversation blocked while its batch waited sends nothing", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      s.feed(text(1, 1000));
      setPolicy(s.db, userKey(s.accountId), { mode: "blocked" });
      s.advance(30_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 0);
      assert.equal(count(s.db, "webhook_deliveries"), 0);
      assert.equal(count(s.db, "notification_batches", "pending_count > 0"), 0, "the batch is closed, not kept for later");
    } finally {
      await srv.close();
    }
  });
});

describe("delivery", () => {
  test("receiver down, then up: retried with backoff and delivered", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      srv.replies.push({ status: 503 });
      s.feed(text(1, 1000));
      s.advance(21_000);
      await s.webhook.tick();
      let d = s.delivery();
      assert.equal(d.status, "pending");
      assert.equal(d.attempts, 1);
      assert.equal(d.last_http_status, 503);
      assert.equal(d.next_attempt_at - s.now(), 5000, "first retry after 5 s (jitter at its maximum)");
      s.advance(4999);
      await s.webhook.tick();
      assert.equal(srv.received.length, 1, "not before the backoff");
      s.advance(1);
      await s.webhook.tick();
      d = s.delivery();
      assert.equal(d.status, "delivered");
      assert.equal(d.attempts, 2);
      assert.equal(srv.received.length, 2);
      assert.equal(srv.received[0]?.raw, srv.received[1]?.raw, "a retry sends the same body (same delivery_id)");
    } finally {
      await srv.close();
    }
  });

  test("4xx other than 408/429 is a permanent failure: no retry", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      srv.replies.push({ status: 404 });
      s.feed(text(1, 1000));
      s.advance(21_000);
      await s.webhook.tick();
      const d = s.delivery();
      assert.equal(d.status, "failed");
      assert.equal(d.attempts, 1);
      assert.equal(d.last_http_status, 404);
      s.advance(3_600_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 1);
      assert.ok(s.logs.some((l) => /ERROR.*Webhook bỏ zalo\.messages.*HTTP 404/.test(l)));
      // 408 and 429 are retried
      for (const status of [408, 429]) {
        srv.replies.push({ status });
        s.feed(text(status, 2000 + status));
        s.advance(21_000);
        await s.webhook.tick();
        assert.equal(s.delivery().status, "pending", String(status));
        assert.equal(s.delivery().last_http_status, status);
        s.advance(10_000);
        await s.webhook.tick();
        assert.equal(s.delivery().status, "delivered", String(status));
      }
    } finally {
      await srv.close();
    }
  });

  test("Retry-After is respected", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      srv.replies.push({ status: 429, headers: { "retry-after": "120" } });
      s.feed(text(1, 1000));
      s.advance(21_000);
      await s.webhook.tick();
      assert.equal(s.delivery().next_attempt_at - s.now(), 120_000);
      s.advance(119_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 1);
      s.advance(1000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 2);
      assert.equal(s.delivery().status, "delivered");
    } finally {
      await srv.close();
    }
  });

  test("a receiver slower than timeout_seconds counts as a failed attempt and is retried", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url, { timeoutMs: 150 });
    try {
      srv.replies.push({ delayMs: 1000 });
      s.feed(text(1, 1000));
      s.advance(21_000);
      const t0 = Date.now();
      await s.webhook.tick();
      assert.ok(Date.now() - t0 < 900, "gave up at the timeout");
      const d = s.delivery();
      assert.equal(d.status, "pending");
      assert.equal(d.attempts, 1);
      assert.match(d.last_error ?? "", /hết thời gian chờ 150 ms/);
    } finally {
      await srv.close();
    }
  });

  test("max attempts and max age end in a logged failure", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url, { maxAttempts: 2, maxAgeMs: 3_600_000 });
    try {
      srv.replies.push({ status: 500 }, { status: 500 });
      s.feed(text(1, 1000));
      s.advance(21_000);
      await s.webhook.tick();
      s.advance(10_000);
      await s.webhook.tick();
      assert.equal(s.delivery().status, "failed");
      assert.match(s.delivery().last_error ?? "", /HTTP 500; đã thử 2 lần/);

      // receiver down for longer than max_age_hours
      const down = await closedPort();
      const t = setup(`http://127.0.0.1:${down}${WEBHOOK_SECRET_PATH}`, { maxAgeMs: 3_600_000 });
      t.feed(text(2, 2000));
      t.advance(21_000);
      await t.webhook.tick();
      assert.equal(t.delivery().status, "pending");
      t.advance(2 * 3_600_000);
      await t.webhook.tick();
      assert.equal(t.delivery().status, "failed");
      assert.match(t.delivery().last_error ?? "", /quá 1 giờ chưa gửi được \(1 lần thử\)/);
      assert.ok(t.logs.some((l) => /ERROR.*Webhook bỏ/.test(l)));
    } finally {
      await srv.close();
    }
  });

  test("durable: pending deliveries and open batches survive a restart and go out from the next process", async () => {
    const tmp = tempDir();
    const file = path.join(tmp.dir, "pz.db");
    const open = () => {
      const db = DatabaseAdapter.openDatabase(file);
      MigrationAdapter.migrate(db);
      return db;
    };
    let srv: WebhookServer | null = null;
    try {
      const port = await closedPort();
      const url = `http://127.0.0.1:${port}${WEBHOOK_SECRET_PATH}`;
      const db1 = open();
      const first = setup(url, {}, db1);
      first.feed(text(1, 1000));
      first.advance(21_000);
      await first.webhook.tick();
      assert.equal(first.delivery().attempts, 1, "receiver down: attempt failed, row kept");
      assert.doesNotMatch(first.delivery().last_error ?? "", /S3CRET|hooks\/automation/, "errors never carry the URL");
      first.feed(groupText(1, 2000)); // an open batch, not yet due, when the process stops
      db1.close();

      srv = await startWebhookServer(port);
      const db2 = open();
      const second = setup(url, {}, db2);
      // the new process's clock starts where the first one did: move past the retry and the batch's window
      second.advance(60_000);
      await second.webhook.tick();
      assert.equal(srv.received.length, 2, "the old pending row and the old open batch");
      assert.deepEqual(srv.received.map((r) => r.body.zalo_thread_id).sort(), [FRIEND_A, GROUP_ID].sort());
      assert.equal(count(db2, "webhook_deliveries", "status = 'delivered'"), 2);
      db2.close();
    } finally {
      await srv?.close();
      tmp.cleanup();
    }
  });

  test("the loop starts, delivers on its own, and stop() flushes open batches at once; never started → never delivers", async () => {
    const srv = await startWebhookServer();
    let running: ReturnType<typeof setup> | null = null;
    try {
      const idle = setup(srv.url);
      idle.feed(text(1, 1000));
      idle.advance(60_000);
      await idle.webhook.stop();
      assert.equal(srv.received.length, 0, "a process that never owned the listener delivers nothing");

      const s = setup(srv.url);
      running = s;
      s.webhook.start();
      s.webhook.hooks.onConnected(); // the loop begins at the listener's first connect
      s.feed(text(2, 2000));
      s.advance(21_000);
      // wait for the loop's delivery to be settled, not just received: a stop() while that POST is still in flight
      // aborts it and gives the row back, and stop() then sends it again (at-least-once; the test would count 3)
      await waitUntil("the loop's delivery", () => count(s.db, "webhook_deliveries", "status = 'delivered'") === 1);
      assert.equal(srv.received.length, 1);
      s.feed(text(3, 3000)); // not due for 20 s on the fake clock: the loop leaves it to stop()
      await s.webhook.stop();
      assert.equal(srv.received.length, 2, "stop() sent the open batch without waiting for its window");
    } finally {
      await running?.webhook.stop(); // a failed assertion must not leave the loop running (the process would not exit)
      await srv.close();
    }
  });
});

describe("session lost", () => {
  test("login_unavailable is soft in the log too: one ERROR per incident, never 'Mất phiên Zalo'; a real loss still says it (review finding 2)", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      for (let i = 0; i < 3; i++) await s.webhook.reportSessionLost("login_unavailable"); // three launchd runs past the threshold
      const errors = () => s.logs.filter((l) => / ERROR /.test(l));
      assert.equal(errors().length, 1);
      assert.match(errors()[0] ?? "", /Sự cố login_unavailable: phiên đăng nhập chưa chắc đã mất, daemon vẫn tự thử lại/);
      assert.ok(!s.logs.some((l) => /Mất phiên Zalo/.test(l)));
      await s.webhook.reportSessionLost("login_failed");
      assert.match(errors()[1] ?? "", /Mất phiên Zalo \(login_failed\)\. .*trang cấu hình \(npx github:vinhmdev\/zano-relay web\)/);
    } finally {
      await srv.close();
    }
  });

  test("listener_kicked: queued once and delivered while the listener keeps reconnecting; a connect leaves it open, a stable connection ends it", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      s.webhook.start();
      s.webhook.hooks.onConnected(); // the listener was up before the other Zalo Web took it: the loop runs
      s.webhook.hooks.onSessionLost("listener_kicked");
      for (let i = 0; i < 5; i++) {
        s.webhook.hooks.onConnected(); // each reconnect opens, then Zalo closes it again
        s.webhook.hooks.onSessionLost("listener_kicked");
      }
      await s.webhook.tick(); // the loop's own pass may have started before the row existed
      await s.webhook.tick();
      assert.equal(srv.received.length, 1, "one notification for the whole spell");
      const b = srv.received[0]?.body ?? {};
      assert.equal(b.event, "zalo.session_lost");
      assert.equal(b.reason, "listener_kicked");
      assert.equal(b.subject, "zalo:session");
      assert.match(String(b.delivery_id), /^zalo\.session_lost:\d+$/);
      assert.equal(b.instance, "default");
      // the listener logs the one ERROR of the spell; the webhook never calls a kicked listener a lost session
      assert.deepEqual(s.logs.filter((l) => / ERROR /.test(l)), []);
      assert.ok(!s.logs.some((l) => /Mất phiên Zalo/.test(l)));
      assert.equal(s.logs.filter((l) => /đã xếp hàng zalo\.session_lost \(listener_kicked, sự cố #\d+\)/.test(l)).length, 1);
      assert.equal(count(s.db, "session_incidents", "resolved_at IS NULL AND reason = 'listener_kicked'"), 1);

      s.webhook.hooks.onListenerStable(); // the other session was closed
      assert.equal(count(s.db, "session_incidents", "resolved_at IS NULL"), 0);
      assert.ok(s.logs.some((l) => /Listener ổn định trở lại: đóng sự cố #\d+ \(listener_kicked\)/.test(l)));
      s.webhook.hooks.onSessionLost("listener_kicked");
      await s.webhook.tick();
      await s.webhook.tick();
      assert.equal(srv.received.length, 2, "a new spell is a new incident");
    } finally {
      await s.webhook.stop();
      await srv.close();
    }
  });

  test("one notification per incident (not per reconnect or restart); reset after the listener connects again", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      s.webhook.hooks.onSessionLost("kicked");
      s.webhook.hooks.onSessionLost("duplicate_connection");
      await s.webhook.reportSessionLost("login_failed");
      assert.equal(srv.received.length, 1, "reportSessionLost delivers right away");
      const b = srv.received[0]?.body ?? {};
      assert.equal(b.event, "zalo.session_lost");
      assert.equal(b.reason, "kicked");
      assert.equal(b.subject, "zalo:session");
      assert.match(String(b.delivery_id), /^zalo\.session_lost:\d+$/);
      assert.equal(count(s.db, "session_incidents"), 1);
      assert.ok(s.logs.some((l) => l.includes("trang cấu hình (npx github:vinhmdev/zano-relay web)")), "the log says how to fix it");

      s.webhook.hooks.onConnected();
      assert.equal(count(s.db, "session_incidents", "resolved_at IS NULL"), 0);
      await s.webhook.reportSessionLost("login_failed");
      assert.equal(srv.received.length, 2, "a new incident after the reset");
      assert.equal(srv.received[1]?.body.reason, "login_failed");
      assert.equal(GetWebhookStatusUseCase.execute(s.db, s.settings).openIncident?.reason, "login_failed");
    } finally {
      await srv.close();
    }
  });

  test("a real session loss replaces an open login_unavailable incident: a delivered one is followed by login_failed (B1 a)", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      await s.webhook.reportSessionLost("login_unavailable");
      await s.webhook.reportSessionLost("login_failed");
      assert.deepEqual(srv.received.map((r) => r.body.reason), ["login_unavailable", "login_failed"]);
      const incidents = s.db.prepare("SELECT reason, resolved_at FROM session_incidents ORDER BY id").all() as Array<{ reason: string; resolved_at: number | null }>;
      assert.equal(incidents.length, 2);
      assert.equal(incidents[0]?.reason, "login_unavailable");
      assert.notEqual(incidents[0]?.resolved_at, null, "the first incident is resolved");
      assert.deepEqual({ ...incidents[1] }, { reason: "login_failed", resolved_at: null });
    } finally {
      await srv.close();
    }
  });

  test("a real session loss replaces an open login_unavailable incident: its pending notification is cancelled, never sent (B1 b)", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      await s.webhook.reportSessionLost("login_unavailable", { drainMs: 0 }); // queued, no attempt yet
      assert.equal(s.delivery().status, "pending");
      await s.webhook.reportSessionLost("login_failed");
      await s.webhook.tick();
      assert.deepEqual(srv.received.map((r) => r.body.reason), ["login_failed"], "exactly one POST, for login_failed");
      const rows = s.db.prepare("SELECT delivery_id, status FROM webhook_deliveries ORDER BY id").all() as Array<{ delivery_id: string; status: string }>;
      assert.deepEqual(rows.map((r) => r.status), ["cancelled", "delivered"]);
      assert.equal(srv.received[0]?.body.delivery_id, rows[1]?.delivery_id);
    } finally {
      await srv.close();
    }
  });

  test("a notification still undelivered when the session comes back is cancelled, not counted as a failure (review nit 5)", async () => {
    const down = await closedPort();
    const s = setup(`http://127.0.0.1:${down}${WEBHOOK_SECRET_PATH}`);
    await s.webhook.reportSessionLost("no_session", { drainMs: 500 });
    assert.equal(s.delivery().status, "pending");
    s.webhook.hooks.onConnected();
    assert.equal(s.delivery().status, "cancelled");
    assert.match(s.delivery().last_error ?? "", /kết nối lại trước khi gửi được/);
    const st = GetWebhookStatusUseCase.execute(s.db, s.settings);
    assert.deepEqual(st.deliveries, { pending: 0, delivered: 0, failed: 0, cancelled: 1 });
    assert.equal(st.lastProblem, null, "a cancelled notification is not a problem");
  });
});

describe("fix round 1", () => {
  test("stop() is bounded by drainMs: a POST in flight to a blackholed receiver is aborted and its attempt given back (review 1)", async () => {
    const signals: AbortSignal[] = [];
    // never answers and ignores its signal: the worst receiver (and the worst fetch)
    const blackhole: FetchLike = (_u, init) => {
      if (init.signal) signals.push(init.signal);
      return new Promise<Response>(() => {});
    };
    const s = setup("https://hooks.example.com/x", { timeoutMs: 10_000 }, undefined, { fetch: blackhole });
    for (let i = 1; i <= 30; i++) pendingMessagesRow(s.db, i, s.clock.t);
    s.webhook.start();
    s.webhook.hooks.onConnected();
    await waitUntil("the loop's first POST", () => signals.length === 1);
    const t0 = performance.now();
    await s.webhook.stop({ drainMs: 500 });
    const took = performance.now() - t0;
    assert.ok(took < 1000, `stop(500) took ${Math.round(took)} ms`);
    assert.ok(signals.length <= 3, `${signals.length} POSTs`);
    assert.equal(count(s.db, "webhook_deliveries", "status = 'pending'"), 30, "nothing failed or lost");
    const attempts = one<{ n: number }>(s.db, "SELECT SUM(attempts) AS n FROM webhook_deliveries").n;
    assert.ok(attempts <= 1, `the aborted POST is not counted (only the drain's timed-out one may be): ${attempts}`);
  });

  test("startup session_lost sends only its own notification, never leftover rows (review 3)", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      pendingMessagesRow(s.db, 1, s.clock.t);
      await s.webhook.reportSessionLost("login_failed", { drainMs: 2000 });
      assert.deepEqual(srv.received.map((r) => r.body.event), ["zalo.session_lost"]);
      const left = one<{ status: string; attempts: number }>(s.db, "SELECT status, attempts FROM webhook_deliveries WHERE event = 'zalo.messages'");
      assert.deepEqual({ ...left }, { status: "pending", attempts: 0 }, "left for the listener owner");
    } finally {
      await srv.close();
    }
  });

  test("session_lost is retried quickly inside the budget, ignoring the backoff (QA D1)", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      srv.replies.push({ status: 503 }, { status: 503 });
      await s.webhook.reportSessionLost("kicked", { drainMs: 5000 });
      assert.equal(srv.received.length, 3);
      assert.deepEqual({ status: s.delivery().status, attempts: s.delivery().attempts }, { status: "delivered", attempts: 3 });
      assert.deepEqual(s.sleeps, [500, 1000], "short fixed pauses, not 5 s / 10 s backoff");
    } finally {
      await srv.close();
    }
  });

  test("the quick session_lost attempts log their real next delay, not the backoff (QA N1)", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      srv.replies.push({ status: 503 }, { status: 503 });
      await s.webhook.reportSessionLost("kicked", { drainMs: 5000 });
      const retries = s.logs.filter((l) => l.includes("chưa gửi được zalo.session_lost"));
      assert.equal(retries.length, 2);
      assert.match(retries[0] ?? "", /\(lần 1\/20\): HTTP 503; thử lại nhanh sau 0,5s$/);
      assert.match(retries[1] ?? "", /\(lần 2\/20\): HTTP 503; thử lại nhanh sau 1s$/);
    } finally {
      await srv.close();
    }
    // the budget ends before the next quick pause: the line gives the normal backoff the row now waits for
    const down = flakyFetch(Infinity);
    const t = setup("https://hooks.example.com/x", {}, undefined, { fetch: down.fetch });
    await t.webhook.reportSessionLost("kicked", { drainMs: 300 });
    assert.equal(down.calls(), 1);
    const line = t.logs.find((l) => l.includes("chưa gửi được zalo.session_lost")) ?? "";
    const due = (t.delivery().next_attempt_at - t.now()) / 1000;
    assert.match(line, new RegExp(`\\(lần 1/20\\): .*; thử lại sau ${String(Math.round(due * 10) / 10).replace(".", ",")}s$`));
    assert.doesNotMatch(line, /nhanh/);
  });

  test("with hold, an undelivered session_lost keeps the process until it is out; it stops early on a signal and at max attempts (QA D1)", async () => {
    // receiver back after four failures: delivered on the fifth try, with the normal backoff between
    const flaky = flakyFetch(4);
    const s = setup("https://hooks.example.com/x", {}, undefined, { fetch: flaky.fetch });
    await s.webhook.reportSessionLost("login_failed", { drainMs: 0, hold: new AbortController().signal });
    assert.equal(s.delivery().status, "delivered");
    assert.equal(flaky.calls(), 5);
    assert.ok(s.logs.some((l) => /Tiến trình ở lại \(không đăng nhập Zalo\)/.test(l)));
    assert.ok(Math.max(...s.sleeps) >= 20_000, "waited out the backoff, not a fixed pause");

    // SIGTERM while held (here during the third attempt): returns at once, the row stays pending
    const down = flakyFetch(Infinity);
    const stop = new AbortController();
    const t = setup("https://hooks.example.com/x", {}, undefined, {
      fetch: (u, init) => {
        if (down.calls() === 2) stop.abort();
        return down.fetch(u, init);
      },
    });
    await t.webhook.reportSessionLost("no_session", { drainMs: 0, hold: stop.signal });
    assert.equal(down.calls(), 3);
    assert.deepEqual({ status: t.delivery().status, attempts: t.delivery().attempts }, { status: "pending", attempts: 2 }, "the aborted third attempt is given back");

    // a receiver that never comes back: the hold ends at max_attempts (process then exits 0)
    const never = flakyFetch(Infinity);
    const u = setup("https://hooks.example.com/x", { maxAttempts: 3 }, undefined, { fetch: never.fetch });
    await u.webhook.reportSessionLost("login_failed", { drainMs: 0, hold: new AbortController().signal });
    assert.equal(u.delivery().status, "failed");
    assert.equal(never.calls(), 3);
  });

  test("3000/3003 then stop with hold: the session_lost notification is pushed until it is out (QA D1)", async () => {
    const flaky = flakyFetch(2);
    const s = setup("https://hooks.example.com/x", {}, undefined, { fetch: flaky.fetch });
    s.webhook.start();
    s.webhook.hooks.onSessionLost("kicked");
    await s.webhook.stop({ drainMs: 0, hold: new AbortController().signal });
    assert.equal(s.delivery().status, "delivered");
    assert.equal(flaky.calls(), 3);
  });

  test("the session_lost of an incident that closed is never sent: the loop waits for the first connect, which cancels it (QA D2)", async () => {
    const srv = await startWebhookServer();
    const db = memoryDb();
    try {
      // run 1: dead session, receiver down → the notification stays pending
      const down = flakyFetch(Infinity);
      const first = setup("https://hooks.example.com/x", {}, db, { fetch: down.fetch });
      await first.webhook.reportSessionLost("login_failed", { drainMs: 0 });
      assert.equal(first.delivery().status, "pending");

      // run 2: the owner logged in again; the receiver is up
      const second = setup(srv.url, {}, db);
      second.advance(60_000);
      second.webhook.start();
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(srv.received.length, 0, "no delivery before the listener connects");
      second.webhook.hooks.onConnected();
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(srv.received.length, 0, "the closed incident's notification was cancelled, not sent");
      assert.equal(second.delivery().status, "cancelled");

      // belt and braces: a session_lost row whose incident is not the open one is cancelled when claimed
      db.prepare(`INSERT INTO webhook_deliveries (delivery_id, target_id, event, payload_json, status, next_attempt_at, created_at, updated_at)
        VALUES ('zalo.session_lost:77', 'config', 'zalo.session_lost', '{}', 'pending', 0, ?, ?)`).run(second.clock.t, second.clock.t);
      await waitUntil("stale row cancelled", () => count(db, "webhook_deliveries", "delivery_id = 'zalo.session_lost:77' AND status = 'cancelled'") === 1);
      assert.equal(srv.received.length, 0);
      await second.webhook.stop();
    } finally {
      await srv.close();
    }
  });

  test("catch-up: history a periodic sync stored after the last notification still hides older gaps (review finding #6)", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      s.feed(text(1, 1000)); // live: notified, watermark T0+1000
      s.advance(21_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 1);
      s.feed(text(2, 5000), "cloud_history"); // stored by a periodic sync after that notification
      s.feedBatch([text(3, 3000), text(4, 6000)], "old_messages"); // listener catch-up
      s.advance(21_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 2);
      assert.equal(srv.received[1]?.body.new_message_count, 1, "only the message newer than T0+5000");
      assert.equal((srv.received[1]?.body.last_sent_at as { epoch_ms: number }).epoch_ms, T0 + 6000);
    } finally {
      await srv.close();
    }
  });

  test("catch-up: a missed message still notifies when a newer live message was stored first (QA L1)", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      s.feed(text(1, 1000)); // live: notified, notified_through_at T0+1000
      s.advance(21_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 1);
      s.feed(text(2, 9000)); // live A, newer: opens a batch
      s.feedBatch([text(3, 5000)], "old_messages"); // missed during an outage: older than A, newer than the last notification
      s.advance(21_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 2);
      assert.equal(srv.received[1]?.body.new_message_count, 2, "A and the missed message");
      // once A is notified, a message older than A is covered by that notification (ADR-0004 §4): not news
      s.feedBatch([text(4, 4000)], "old_messages");
      s.advance(21_000);
      await s.webhook.tick();
      assert.equal(srv.received.length, 2);
    } finally {
      await srv.close();
    }
  });
});

test("status shows the outbox with the URL masked to scheme and host", async () => {
  const srv = await startWebhookServer();
  const s = setup(srv.url);
  try {
    srv.replies.push({ status: 503 });
    s.feed(text(1, 1000));
    s.advance(21_000);
    await s.webhook.tick();
    const st = GetWebhookStatusUseCase.execute(s.db, s.settings);
    assert.deepEqual(st.targets.map((t) => [t.targetId, t.urlMasked, t.pendingDeliveryCount]), [["config", `http://127.0.0.1:${srv.port}/…cdef`, 1]]);
    assert.deepEqual(st.deliveries, { pending: 1, delivered: 0, failed: 0, cancelled: 0 });
    assert.equal(st.lastProblem?.lastHttpStatus, 503);
    const json = JSON.stringify(GetWebhookStatusUseCase.describe(st, s.settings, "default"));
    assert.doesNotMatch(json, /S3CRET|hooks\/automation/);
    assert.match(json, /"pending":1/);
  } finally {
    await srv.close();
  }
});

describe("source instance and account (ADR-0005)", () => {
  test("a named instance's notifications carry its name; a row that names no account says null and leaves the header out", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url, {}, undefined, {}, "work");
    try {
      s.webhook.hooks.onConnected();
      s.feed(text(1, 1000));
      s.advance(21_000);
      await s.webhook.tick();
      const msgs = srv.received.find((r) => r.body.event === "zalo.messages");
      assert.equal(msgs?.body.instance, "work");
      assert.equal(msgs?.body.account_zalo_uid, OWN_ID);
      assert.equal(msgs?.headers["x-zano-relay-instance"], "work");
      assert.equal(msgs?.headers["x-zano-relay-account"], OWN_ID);
      // queued before instances existed (or by a database that could not tell the account): the fields are added on send
      const t = s.now();
      s.db.prepare(`INSERT INTO webhook_deliveries (delivery_id, target_id, event, account_id, payload_json, status, next_attempt_at, created_at, updated_at)
        VALUES ('zalo.messages:9:1-1', 'config', 'zalo.messages', NULL, '{"event":"zalo.messages","delivery_id":"zalo.messages:9:1-1"}', 'pending', 0, ?, ?)`).run(t, t);
      await s.webhook.tick();
      const old = srv.received.find((r) => r.body.delivery_id === "zalo.messages:9:1-1");
      assert.deepEqual(old?.body, { event: "zalo.messages", delivery_id: "zalo.messages:9:1-1", instance: "work", account_zalo_uid: null });
      assert.equal(old?.headers["x-zano-relay-instance"], "work");
      assert.equal("x-zano-relay-account" in (old?.headers ?? {}), false);
      // the stored payload is left as it was queued
      assert.equal(s.delivery("delivery_id = 'zalo.messages:9:1-1'").payload_json, '{"event":"zalo.messages","delivery_id":"zalo.messages:9:1-1"}');
    } finally {
      await s.webhook.stop();
      await srv.close();
    }
  });
});

describe("several targets (ADR-0007 §10)", () => {
  const add = (s: ReturnType<typeof setup>, label: string, url: string, events: Array<"zalo.messages" | "zalo.session_lost"> = ["zalo.messages", "zalo.session_lost"]) =>
    new ManagePingTargetsUseCase(s.db, s.settings, s.now).add({ kind: "custom", label, url, events, isEnabled: true });
  const rows = (db: Db) => db.prepare("SELECT target_id, status FROM webhook_deliveries ORDER BY id").all().map((r) => `${String(r.target_id)} ${String(r.status)}`);

  test("each enabled target gets the same notification once; one that is down, refuses or hangs never holds the others", async () => {
    const good = await startWebhookServer();
    const slow = await startWebhookServer();
    const refusing = await startWebhookServer();
    const s = setup(good.url, { timeoutMs: 400 });
    try {
      const hanging = add(s, "Treo", slow.url.replace("cdef", "0002"));
      const gone = add(s, "Từ chối", refusing.url.replace("cdef", "0003"));
      const down = add(s, "Tắt máy", `http://127.0.0.1:${await closedPort()}/hooks/whk_S3CRETdown`);
      slow.replies.push({ delayMs: 5_000 });
      refusing.replies.push({ status: 404 });
      s.feed(text(1, 1000));
      s.advance(21_000);
      const pass = s.webhook.tick();
      await waitUntil("the good target", () => good.received.length === 1);
      assert.equal(s.delivery(`target_id = '${hanging.targetId}'`).status, "pending", "the hanging one is still in flight");
      await pass;
      assert.deepEqual(rows(s.db), ["config delivered", `${hanging.targetId} pending`, `${gone.targetId} failed`, `${down.targetId} pending`]);
      assert.equal(good.received[0]?.body.delivery_id, refusing.received[0]?.body.delivery_id, "receivers see one delivery_id");
      assert.ok(s.logs.some((l) => /Webhook bỏ zalo\.messages:\S+ tới «Từ chối»: HTTP 404/.test(l)));

      // while one target hangs, the next passes keep delivering to the others
      slow.replies.push({ delayMs: 5_000 });
      s.advance(60_000);
      const hung = s.webhook.tick();
      s.feed(text(2, 2000));
      s.advance(21_000);
      void s.webhook.tick();
      await waitUntil("the second message at the good target", () => good.received.length === 2);
      await hung;
      await s.webhook.tick();
    } finally {
      await s.webhook.stop({ drainMs: 0 });
      await Promise.all([good.close(), slow.close(), refusing.close()]);
    }
  });

  test("a target gets only the events it asks for; one turned off or deleted has its waiting rows cancelled, and one added later is used at once", async () => {
    const srv = await startWebhookServer();
    const late = await startWebhookServer();
    const s = setup(srv.url);
    const manage = new ManagePingTargetsUseCase(s.db, s.settings, s.now);
    try {
      manage.update("config", 1, { events: ["zalo.session_lost"] });
      s.feed(text(1, 1000));
      s.advance(21_000);
      await s.webhook.tick();
      assert.equal(count(s.db, "webhook_deliveries"), 0, "no target wants new messages");
      assert.equal(count(s.db, "notification_batches"), 0, "nothing is collected for nobody");

      const second = add(s, "Thêm sau", late.url, ["zalo.messages"]);
      s.feed(text(2, 2000));
      s.advance(21_000);
      late.replies.push({ status: 503 });
      await s.webhook.tick();
      assert.deepEqual(rows(s.db), [`${second.targetId} pending`]);
      manage.update(second.targetId, second.version, { isEnabled: false });
      assert.deepEqual(rows(s.db), [`${second.targetId} cancelled`]);

      // a row left behind for a target that is gone is cancelled when claimed, never sent elsewhere
      manage.remove(second.targetId, null);
      const t = s.now();
      s.db.prepare(`INSERT INTO webhook_deliveries (delivery_id, target_id, event, payload_json, status, next_attempt_at, created_at, updated_at)
        VALUES ('zalo.messages:1:9-9', ?, 'zalo.messages', '{}', 'pending', 0, ?, ?)`).run(second.targetId, t, t);
      await s.webhook.tick();
      assert.deepEqual(rows(s.db), [`${second.targetId} cancelled`, `${second.targetId} cancelled`]);
      assert.equal(srv.received.length, 0);
      assert.equal(late.received.length, 1);
    } finally {
      await Promise.all([srv.close(), late.close()]);
    }
  });

  test("a broken webhook_targets.json stops nothing that is queued: rows and batches wait, the log says why once, and they go out once it is fixed", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      new ManagePingTargetsUseCase(s.db, s.settings, s.now).importConfigUrl();
      const good = fs.readFileSync(s.settings.targetsFile, "utf8");
      fs.writeFileSync(s.settings.targetsFile, good.slice(0, 40), { mode: 0o600 });
      s.feed(text(1, 1000));
      s.advance(21_000);
      await s.webhook.tick();
      await s.webhook.tick();
      assert.equal(srv.received.length, 0);
      assert.equal(s.logs.filter((l) => /webhook_targets|targets-\d+\.json bị hỏng/.test(l)).length, 1);
      fs.writeFileSync(s.settings.targetsFile, good, { mode: 0o600 });
      await s.webhook.tick();
      assert.equal(srv.received.length, 1);
    } finally {
      await srv.close();
    }
  });

  test("start() moves notify.webhook_url into the file once; a different URL in config.yaml later is ignored with a warning", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url);
    try {
      s.webhook.start();
      assert.equal(fs.statSync(s.settings.targetsFile).mode & 0o777, 0o600);
      assert.ok(s.logs.some((l) => /đã chuyển notify\.webhook_url sang webhook_targets\.json/.test(l)));
      const again = setup("https://hooks.example.com/whk_S3CRETother", { targetsFile: s.settings.targetsFile }, s.db);
      again.webhook.start();
      assert.ok(again.logs.some((l) => /WARN.*notify\.webhook_url trong config\.yaml không còn được đọc/.test(l)));
      assert.deepEqual(new ManagePingTargetsUseCase(s.db, again.settings).list().items.map((t) => t.targetId), ["config"]);
      await again.webhook.stop();
      await s.webhook.stop();
    } finally {
      await srv.close();
    }
  });

  test("a session loss is pushed to every target side by side; the one that is down keeps the process, the other is not held", async () => {
    const srv = await startWebhookServer();
    const s = setup(srv.url, { maxAttempts: 4 });
    try {
      const down = add(s, "Tắt máy", `http://127.0.0.1:${await closedPort()}/hooks/whk_S3CRETdown`);
      await s.webhook.reportSessionLost("login_failed", { hold: new AbortController().signal });
      assert.deepEqual(rows(s.db), ["config delivered", `${down.targetId} failed`]);
      assert.equal(srv.received.length, 1);
    } finally {
      await srv.close();
    }
  });
});
