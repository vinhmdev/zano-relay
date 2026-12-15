import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { PNG } from "pngjs";
import { DaemonModule, type DaemonOptions, type DaemonOutcome } from "../../../src/bootstrap/daemon_module.ts";
import type { HttpHandle } from "../../../src/bootstrap/mcp_module.ts";
import { DatabaseAdapter, type Db } from "../../../src/core/database/database_adapter.ts";
import { LoggerAdapter } from "../../../src/core/logging/logger_adapter.ts";
import { MigrationAdapter } from "../../../src/core/database/migration_adapter.ts";
import type { ResolvedConfig } from "../../../src/shared/config/app_config.ts";
import { FRIEND_A, OWN_ID, T0, userMsg } from "../../fixtures/zalo_payload_fixture.ts";
import { MessageMapper } from "../../../src/domains/messaging/messages/index.ts";
import { IngestPayloadUseCase } from "../../../src/domains/sync/ingest/index.ts";
import { conversationOf } from "../../support/draft_fixture.ts";
import { count, one, tempDir } from "../../support/database_fixture.ts";
import { isolatedHome, writeConfig } from "../../support/home_fixture.ts";
import { callTool, connectInMemory, loadTestConfig, photoAt, SEND_ON, seedArchive, testContext } from "../../support/mcp_fixture.ts";
import { localOnly, startMediaServer } from "../../support/media_server_fixture.ts";
import { FakeZaloClient } from "../../support/zalo_client_fake.ts";
import { closedPort, startWebhookServer, WEBHOOK_SECRET_PATH } from "../../support/webhook_server_fixture.ts";
import { LoginUnavailableError, SessionExpiredError } from "../../../src/domains/identity/session/index.ts";
import { ListenerLeaseRepository } from "../../../src/domains/sync/listener_leases/index.ts";
import { CloudThreadRepository } from "../../../src/domains/messaging/outbound/index.ts";

isolatedHome();

const CHILD = path.resolve("tests/support/mcp_stdio_child_fixture.ts");
const TOKEN = "d".repeat(40);
const until = async (what: string, ok: () => boolean | Promise<boolean>, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

/** A daemon running in this process against FakeZaloClient, with a handle to stop it. */
async function startDaemon(db: Db, config: ResolvedConfig, over: Partial<DaemonOptions> = {}) {
  const zalo = new FakeZaloClient();
  let stop: () => void = () => {};
  const ready: { value: { http: HttpHandle | null } | null } = { value: null };
  const outcome: Promise<DaemonOutcome> = DaemonModule.run({
    db, config, log: LoggerAdapter.silentLogger, connect: async () => zalo,
    onStop: (fn) => {
      stop = fn;
      return () => {};
    },
    onReady: (r) => { ready.value = r; },
    sleep: async () => {},
    ...over,
  });
  await until("daemon ready", () => ready.value !== null || count(db, "listener_leases", "holder_kind = 'daemon'") === 1);
  return { zalo, outcome, stop: () => stop(), http: () => ready.value?.http ?? null };
}

function fileDb(config: ResolvedConfig): Db {
  const db = DatabaseAdapter.openDatabase(config.paths.dbFile);
  MigrationAdapter.migrate(db);
  return db;
}

describe("one daemon + three concurrent stdio MCP clients on one SQLite file", () => {
  test("one listener lease holder; all read; listener writes are visible to all; sends serialized by shared pacing and limits; no SQLITE_BUSY", async () => {
    const tmp = tempDir();
    const yaml = `${SEND_ON(["Nguyễn Văn Đạt"]).replace("per_minute: 3", "per_minute: 4")}sync:\n  enabled: false\n`;
    const configFile = writeConfig(path.join(tmp.dir, "config.yaml"), `data_dir: ./data\n${yaml}`);
    const config = loadTestConfig(tmp.dir, yaml);
    fs.mkdirSync(path.join(tmp.dir, "data"), { recursive: true, mode: 0o700 });
    const db = fileDb(config);
    await seedArchive(db);
    const daemon = await startDaemon(db, config);
    const eventLog = path.join(tmp.dir, "events.jsonl");
    const stderrs: string[] = ["", "", ""];
    const clients: Client[] = [];
    try {
      // three agents, each its own `mcp` process over stdio
      await Promise.all([0, 1, 2].map(async (i) => {
        const transport = new StdioClientTransport({
          command: process.execPath, args: [CHILD], stderr: "pipe", cwd: tmp.dir,
          env: { PATH: process.env.PATH ?? "", HOME: tmp.dir, ZANO_RELAY_CONFIG: configFile, PZ_EVENT_LOG: eventLog, PZ_FAKE_MSGID_BASE: String(9_100_000_000_000 + i * 1000) },
        });
        transport.stderr?.on("data", (c: Buffer) => { stderrs[i] += c.toString("utf8"); });
        const c = new Client({ name: `agent-${i}`, version: "1.0.0" });
        await c.connect(transport);
        clients[i] = c;
      }));

      // exactly one listener lease holder: the daemon
      assert.equal(count(db, "listener_leases"), 1);
      assert.equal(one<{ holder_kind: string; pid: number }>(db, "SELECT holder_kind, pid FROM listener_leases").holder_kind, "daemon");
      for (const c of clients) {
        const st = await callTool(c, "get_sync_status");
        assert.equal((st.data.this_process as { owns_listener: boolean }).owns_listener, false);
        const acc = (st.data.accounts as Array<{ listener_lease: { holder_kind: string; pid: number } }>)[0];
        assert.equal(acc?.listener_lease.holder_kind, "daemon");
        assert.equal(acc?.listener_lease.pid, process.pid);
      }

      // all three read concurrently
      const reads = await Promise.all(clients.map((c) => callTool(c, "get_messages", { conversation: "nguyen van dat" })));
      for (const r of reads) assert.equal(r.isError, false);

      // the daemon's listener stores a new message; every agent sees it
      daemon.zalo.listener.fire("message", userMsg("8200000000001", { content: "Tin mới qua listener của daemon", ts: String(T0 + 5_000_000) }));
      for (const c of clients) {
        const r = await callTool(c, "search_messages", { query: "listener cua daemon" });
        assert.equal((r.data.results as unknown[]).length, 1);
      }

      // six sends at once from three processes: the shared limit admits 4, the shared pacer spaces them ≥ 1.5 s
      const sends = await Promise.all(clients.flatMap((c, i) => [0, 1].map((k) => callTool(c, "send_message", { conversation: "nguyen van dat", text: `agent ${i} tin ${k}` }))));
      const statuses = sends.map((r) => String(r.data.status)).sort();
      assert.deepEqual(statuses, ["refused", "refused", "sent", "sent", "sent", "sent"]);
      for (const r of sends.filter((x) => x.data.status === "refused")) assert.match(String(r.data.reason), /lần\/phút/);
      const at = fs.readFileSync(eventLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { event: string; at: number })
        .filter((e) => e.event === "sendMessage").map((e) => e.at).sort((a, b) => a - b);
      assert.equal(at.length, 4);
      for (let i = 1; i < at.length; i++) assert.ok((at[i] as number) - (at[i - 1] as number) >= 1450, `gap ${(at[i] as number) - (at[i - 1] as number)} ms`);
      assert.equal(count(db, "messages", "source = 'sent'"), 4);
      assert.equal(count(db, "send_attempts", "status = 'sent'"), 4);
      assert.equal(count(db, "send_attempts", "status = 'refused'"), 2);

      // no SQLITE_BUSY anywhere
      for (const r of [...reads, ...sends]) assert.doesNotMatch(JSON.stringify(r.data), /SQLITE_BUSY|database is locked/);
      for (const e of stderrs) assert.doesNotMatch(e, /SQLITE_BUSY|database is locked/);
    } finally {
      await Promise.all(clients.map((c) => c.close()));
      daemon.stop();
      const outcome = await daemon.outcome;
      assert.equal(outcome.status, "stopped");
      assert.equal(count(db, "listener_leases"), 0, "lease released on stop");
      // the stdio children never started a listener
      await until("children exit", () => fs.readFileSync(eventLog, "utf8").split("\n").filter((l) => l.includes('"exit"')).length === 3);
      const exits = fs.readFileSync(eventLog, "utf8").split("\n").filter((l) => l.includes('"exit"')).map((l) => JSON.parse(l) as { listenerStarts: number });
      assert.deepEqual(exits.map((e) => e.listenerStarts), [0, 0, 0]);
      assert.equal(daemon.zalo.listener.started, 1);
      db.close();
      tmp.cleanup();
    }
  });
});

describe("daemon", () => {
  async function setup(yaml: string) {
    const tmp = tempDir();
    fs.mkdirSync(path.join(tmp.dir, "data"), { recursive: true, mode: 0o700 });
    const config = loadTestConfig(tmp.dir, yaml);
    const db = fileDb(config);
    await seedArchive(db);
    return { tmp, config, db, done: () => { db.close(); tmp.cleanup(); } };
  }

  test("a second listener holder (daemon or listen) is refused while one runs", async () => {
    const s = await setup("sync:\n  enabled: false\n");
    try {
      const first = await startDaemon(s.db, s.config);
      const second = await DaemonModule.run({ db: s.db, config: s.config, log: LoggerAdapter.silentLogger, connect: async () => new FakeZaloClient(), onStop: () => () => {} });
      assert.equal(second.status, "blocked");
      if (second.status === "blocked") assert.match(second.message, /daemon, pid/);
      first.stop();
      await first.outcome;
    } finally {
      s.done();
    }
  });

  test("QA D2: a live lease is seen before login; without --launchd → blocked, with it → waits, then takes over", async () => {
    const s = await setup("sync:\n  enabled: false\n");
    try {
      const first = await startDaemon(s.db, s.config);
      let logins = 0;
      const connect = async () => { logins++; return new FakeZaloClient(); };
      const blocked = await DaemonModule.run({ db: s.db, config: s.config, log: LoggerAdapter.silentLogger, connect, onStop: () => () => {} });
      assert.equal(blocked.status, "blocked");
      assert.equal(logins, 0, "no Zalo login while another process holds the listener");

      let ready = false;
      let stopSecond: () => void = () => {};
      const waiting = DaemonModule.run({
        db: s.db, config: s.config, log: LoggerAdapter.silentLogger, connect, waitForListener: true, leasePollMs: 5,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        onStop: (fn) => { stopSecond = fn; return () => {}; },
        onReady: () => { ready = true; },
      });
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(logins, 0, "still waiting, still no login");
      first.stop();
      await first.outcome;
      await until("second daemon takes the listener", () => ready);
      assert.equal(logins, 1);
      stopSecond();
      assert.equal((await waiting).status, "stopped");
    } finally {
      s.done();
    }
  });

  test("a waiting daemon announces the wait only once its stop handler is installed: a SIGTERM sent on seeing the line is handled", async () => {
    const s = await setup("sync:\n  enabled: false\n");
    try {
      const first = await startDaemon(s.db, s.config);
      const events: string[] = [];
      let stopWaiting: () => void = () => {};
      const waiting = DaemonModule.run({
        db: s.db, config: s.config, connect: async () => new FakeZaloClient(), waitForListener: true, leasePollMs: 5,
        log: { ...LoggerAdapter.silentLogger, warn: (m: string) => { if (/Daemon chờ/.test(m)) events.push("announced"); } },
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        onStop: (fn) => { events.push("handler"); stopWaiting = fn; return () => {}; },
      });
      await until("the wait is announced", () => events.includes("announced"));
      const order = [...events];
      stopWaiting();
      const status = (await waiting).status;
      first.stop();
      await first.outcome;
      assert.deepEqual(order, ["handler", "announced"]);
      assert.equal(status, "stopped");
    } finally {
      s.done();
    }
  });

  test("QA D1: HTTP without a token, or nothing to do, fails before any Zalo login", async () => {
    const s = await setup("sync:\n  enabled: false\nhttp:\n  enabled: true\n");
    try {
      let logins = 0;
      const connect = async () => { logins++; return new FakeZaloClient(); };
      await assert.rejects(DaemonModule.run({ db: s.db, config: s.config, log: LoggerAdapter.silentLogger, connect, onStop: () => () => {} }), { name: "HttpConfigError" });
      const idle = { ...s.config, http: { ...s.config.http, enabled: false }, listener: { ...s.config.listener, mode: "off" as const } };
      await assert.rejects(DaemonModule.run({ db: s.db, config: idle, log: LoggerAdapter.silentLogger, connect, onStop: () => () => {} }), { name: "ConfigError" });
      assert.equal(logins, 0);
      assert.equal(count(s.db, "listener_leases"), 0);
    } finally {
      s.done();
    }
  });

  test("periodic sync runs in the daemon through the shared pacer, and catch-up is asked on connect", async () => {
    const s = await setup("sync:\n  enabled: true\n  scopes: [contacts, groups]\n");
    try {
      const d = await startDaemon(s.db, s.config, { periodicSync: { firstRunDelayMs: 0 } });
      // the archive seed was sync run #1; the daemon's first periodic run is #2
      await until("periodic sync", () => count(s.db, "sync_runs", "command = 'sync' AND status = 'done'") === 2);
      assert.equal(d.zalo.count("getAllFriends"), 1);
      assert.equal(d.zalo.count("getCloudMessage"), 0, "group_history not in scopes");
      assert.equal(d.zalo.listener.oldMessageRequests.length, 2, "catch-up (1-1 and groups) on connect by default");
      d.stop();
      await d.outcome;
    } finally {
      s.done();
    }
  });

  test("auto-download stores images that arrive through the listener", async () => {
    const png = PNG.sync.write(new PNG({ width: 2, height: 2 }));
    const server = await startMediaServer({ "/a.png": { body: png, contentType: "image/png" } });
    const s = await setup("media:\n  auto_download: images\nsync:\n  enabled: false\n");
    try {
      const d = await startDaemon(s.db, s.config, { downloadPolicy: localOnly });
      d.zalo.listener.fire("message", photoAt("8300000000001", server.url("/a.png")));
      await until("auto download", () => count(s.db, "media_files") === 1);
      assert.equal(server.hits["/a.png"], 1);
      d.stop();
      await d.outcome;
    } finally {
      await server.close();
      s.done();
    }
  });

  test("the daemon's HTTP MCP owns the listener: catch_up_messages asks the listener and sync_from_phone runs over it", async () => {
    const s = await setup(`sync:\n  enabled: false\n${SEND_ON(["Nguyễn Văn Đạt"]).replace("dry_run: false", "dry_run: true")}`);
    try {
      const config: ResolvedConfig = { ...s.config, http: { ...s.config.http, enabled: true, port: 0, token: TOKEN } };
      const d = await startDaemon(s.db, config);
      const url = d.http()?.url;
      assert.ok(url);
      const c = new Client({ name: "http-agent", version: "1.0.0" });
      await c.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }));
      const st = await callTool(c, "get_sync_status");
      assert.equal((st.data.this_process as { owns_listener: boolean }).owns_listener, true);
      const before = d.zalo.listener.oldMessageRequests.length;
      const cu = await callTool(c, "catch_up_messages");
      assert.equal(cu.data.via, "listener");
      assert.equal(d.zalo.listener.oldMessageRequests.length, before + 2);
      const phone = await callTool(c, "sync_from_phone", { since: "3d" });
      assert.equal(phone.data.status, "done");
      assert.equal(d.zalo.count("syncMessages"), 1);
      assert.equal(d.zalo.listener.started, 1, "phone sync reused the running listener");
      await c.close();
      d.stop();
      await d.outcome;
    } finally {
      s.done();
    }
  });

  test("MCP sync_from_phone returns isError with status=stopped_early when pull stops, and note when messages are skipped", async () => {
    const s = await setup("sync:\n  enabled: false\n");
    try {
      const config: ResolvedConfig = { ...s.config, http: { ...s.config.http, enabled: true, port: 0, token: TOKEN } };
      const d = await startDaemon(s.db, config);
      const url = d.http()?.url;
      assert.ok(url);
      const c = new Client({ name: "http-agent-phone-errors", version: "1.0.0" });
      await c.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }));

      // 1. Early stop: must report isError=true and status="stopped_early", never "done"
      d.zalo.phone = { errors: [{ partition: "p0", code: 500 }], conversations: [] };
      const stopped = await callTool(c, "sync_from_phone", { since: "all" });
      assert.equal(stopped.isError, true);
      assert.equal(stopped.data.status, "stopped_early");
      assert.equal(stopped.data.phone_conversations, 0);
      assert.equal(stopped.data.phone_conversations_received, 0);
      assert.match(stopped.data.phone_stopped_because as string, /điện thoại không gửi được 1 phần lịch sử/);
      assert.match(stopped.data.error as string, /dừng giữa chừng/);
      assert.equal(stopped.data.phone_conversations_without_messages, 0);

      // the phone declines before anything is received: an error result with the reason, not "stopped midway" or a part to fill in (N1)
      d.zalo.failures.syncMessages = [new Error("Điện thoại đã từ chối yêu cầu.")];
      const declined = await callTool(c, "sync_from_phone", { since: "all" });
      assert.equal(declined.isError, true);
      assert.equal(declined.data.status, "stopped_early");
      assert.match(declined.data.error as string, /^Kéo từ điện thoại không xong: Điện thoại đã từ chối yêu cầu\./);
      assert.doesNotMatch(declined.data.error as string, /dừng giữa chừng|bổ sung phần còn thiếu/);

      // 1b. Partial history failure (conversations.length > 0 && errors.length > 0): stores conversations AND returns stopped_early (F2)
      d.zalo.phone = {
        errors: [{ partition: "p9", code: 500 }],
        conversations: [{
          threadId: FRIEND_A, type: 0, lastTs: T0, lastMsgId: "9000", lastCliMsgId: "9000", respondedByMe: false, partition: "p1",
          messages: [{ msgId: "9000", cliMsgId: "9000", uidFrom: FRIEND_A, ts: T0, msgType: 1, status: 4, content: "kept" }],
        }],
      };
      const partial = await callTool(c, "sync_from_phone", { since: "all" });
      assert.equal(partial.isError, true);
      assert.equal(partial.data.status, "stopped_early");
      assert.equal(partial.data.phone_conversations, 1);
      assert.equal(partial.data.phone_parts_failed, 1);
      assert.match(partial.data.phone_stopped_because as string, /điện thoại không gửi được 1 phần lịch sử/);

      // 2. Completed pull with an unusable timestamp message: status="done" with skipped note
      d.zalo.phone = {
        errors: [],
        conversations: [{
          threadId: FRIEND_A, type: 0, lastTs: T0, lastMsgId: "9002", lastCliMsgId: "9002", respondedByMe: false, partition: "p1",
          messages: [
            { msgId: "9001", cliMsgId: "9001", uidFrom: FRIEND_A, ts: Number.NaN, msgType: 1, status: 4, content: "bad-ts" },
            { msgId: "9002", cliMsgId: "9002", uidFrom: FRIEND_A, ts: T0, msgType: 1, status: 4, content: "ok" },
          ],
        }],
      };
      const doneWithSkipped = await callTool(c, "sync_from_phone", { since: "all" });
      assert.equal(doneWithSkipped.isError, false);
      assert.equal(doneWithSkipped.data.status, "done");
      assert.equal(doneWithSkipped.data.phone_messages_skipped, 1);
      assert.match(doneWithSkipped.data.note as string, /bỏ qua 1 tin không lưu được/);

      // 3. The save ran to the end and the only problem is that too many messages could not be stored (here: times above 8.64e15 ms, what a
      // JavaScript Date cannot hold): still an error with status "stopped_early", but it does not say the pull stopped midway (QA 49cf253 F2, F4)
      const beyondDate = 8.64e15 + 1;
      const threeBeyondDate = [9101, 9102, 9103].map((id) => ({ msgId: String(id), cliMsgId: String(id), uidFrom: FRIEND_A, ts: beyondDate, msgType: 1, status: 4, content: "late" }));
      d.zalo.phone = {
        errors: [],
        conversations: [{ threadId: FRIEND_A, type: 0, lastTs: T0, lastMsgId: "9103", lastCliMsgId: "9103", respondedByMe: false, partition: "p1", messages: threeBeyondDate }],
      };
      const notStored = await callTool(c, "sync_from_phone", { since: "all" });
      assert.equal(notStored.isError, true);
      assert.equal(notStored.data.status, "stopped_early");
      assert.equal(notStored.data.phone_too_many_not_stored, true);
      assert.equal(notStored.data.phone_messages_skipped, 3);
      assert.equal(notStored.data.phone_parts_failed, 0);
      assert.match(notStored.data.error as string, /^Kéo từ điện thoại đã lưu xong nhưng quá nhiều tin không lưu được \(3\/3 tin\)/);
      assert.match(notStored.data.error as string, /Tin không lưu được sẽ vẫn không lưu được khi chạy lại/);
      assert.doesNotMatch(notStored.data.error as string, /dừng giữa chừng|bổ sung phần còn thiếu/);

      // the same, with a history part the phone failed to send: that really is a pull with something missing, and keeps its words
      d.zalo.phone = {
        errors: [{ partition: "p9", code: 500 }],
        conversations: [{ threadId: FRIEND_A, type: 0, lastTs: T0, lastMsgId: "9103", lastCliMsgId: "9103", respondedByMe: false, partition: "p1", messages: threeBeyondDate }],
      };
      const notStoredAndFailed = await callTool(c, "sync_from_phone", { since: "all" });
      assert.equal(notStoredAndFailed.isError, true);
      assert.equal(notStoredAndFailed.data.status, "stopped_early");
      assert.equal(notStoredAndFailed.data.phone_too_many_not_stored, true);
      assert.equal(notStoredAndFailed.data.phone_parts_failed, 1);
      assert.match(notStoredAndFailed.data.error as string, /^Kéo từ điện thoại dừng giữa chừng: /);

      await c.close();
      d.stop();
      await d.outcome;
    } finally {
      s.done();
    }
  });

  test("draft review in \"Cloud của tôi\": the daemon links Cloud from the owner's note, posts the notice of a draft an agent's send_message became, and acts on his reply (ADR-0007 §7.2)", async () => {
    const s = await setup("sync:\n  enabled: false\nsend:\n  dry_run: false\ncloud_review:\n  enabled: true\n");
    const CLOUD = "9001000000000000777";
    try {
      const d = await startDaemon(s.db, s.config, { cloudReviewPollMs: 5, cloudReviewCatchUpSettleMs: 0 });
      try {
        const accountId = one<{ id: number }>(s.db, "SELECT id FROM accounts").id;
        const ingest = new IngestPayloadUseCase(s.db, accountId);
        const ownerSays = (id: string, content: string, quoteMsgId?: string) => ingest.message(MessageMapper.fromZaloMessage(userMsg(id, {
          uidFrom: "0", idTo: CLOUD, content, ts: String(Date.now()),
          ...(quoteMsgId ? { quote: { ownerId: OWN_ID, cliMsgId: 0, globalMsgId: Number(quoteMsgId), cliMsgType: 1, ts: Date.now(), msg: "", attach: "", fromD: "", ttl: 0 } } : {}),
        }), "listen", OWN_ID));
        // an agent (its own MCP process) sends into FRIEND_A's chat, Chỉ nháp by default, with sending off: it becomes a draft
        const agent = await connectInMemory(testContext(s.db, s.config).ctx);
        const sent = await callTool(agent, "send_message", { conversation: String(conversationOf(s.db, FRIEND_A).id), text: "Hẹn 7h nhé" });
        await agent.close();
        assert.equal(sent.data.status, "drafted", JSON.stringify(sent.data));
        const draft = one<{ id: number; shortCode: string }>(s.db, "SELECT id, short_code AS shortCode FROM drafts WHERE created_via = 'send_message'");
        // nothing linked: a code opens; the owner types it in "Cloud của tôi" on his phone
        await until("link code", () => count(s.db, "cloud_review_state", "link_code IS NOT NULL") === 1);
        const code = one<{ link_code: string }>(s.db, "SELECT link_code FROM cloud_review_state").link_code;
        ownerSays("8700000000001", `Zano ${code}`);
        // linked, and nothing posted until the owner confirms on the page that the named thread is "Cloud của tôi"
        await until("linked", () => count(s.db, "cloud_threads") === 1);
        assert.equal(d.zalo.calls.filter((c) => c.method === "sendMessage").length, 0);
        new CloudThreadRepository(s.db).confirm(accountId, Date.now());
        await until("notice posted", () => count(s.db, "drafts", "id = ? AND cloud_notice_status = 'sent'", draft.id) === 1);
        const notice = d.zalo.calls.find((c) => c.method === "sendMessage" && c.args[1] === CLOUD);
        assert.match((notice?.args[0] as { msg: string }).msg, new RegExp(`^Nháp ${draft.shortCode} · Chat với `));
        // the owner answers "huỷ" to the notice; the listener stores it
        const noticeMsgId = one<{ cloud_msg_id: string }>(s.db, "SELECT cloud_msg_id FROM drafts WHERE id = ?", draft.id).cloud_msg_id;
        ownerSays("8700000000002", "huỷ", noticeMsgId);
        await until("draft discarded", () => count(s.db, "drafts", "id = ? AND status = 'discarded' AND decided_via = 'owner_zalo'", draft.id) === 1);
        assert.equal(d.zalo.calls.filter((c) => c.method === "sendMessage" && c.args[1] !== CLOUD).length, 0, "nothing anywhere but Cloud");
        // a second draft, and "ok" to its notice: sent through the daemon's own outbound wiring, with the send switch off
        const agent2 = await connectInMemory(testContext(s.db, s.config).ctx);
        assert.equal((await callTool(agent2, "send_message", { conversation: String(conversationOf(s.db, FRIEND_A).id), text: "Mai gặp nhé" })).data.status, "drafted");
        await agent2.close();
        const draft2 = one<{ id: number }>(s.db, "SELECT id FROM drafts WHERE created_via = 'send_message' AND id <> ?", draft.id);
        await until("second notice posted", () => count(s.db, "drafts", "id = ? AND cloud_notice_status = 'sent'", draft2.id) === 1);
        const notice2MsgId = one<{ cloud_msg_id: string }>(s.db, "SELECT cloud_msg_id FROM drafts WHERE id = ?", draft2.id).cloud_msg_id;
        ownerSays("8700000000003", "ok", notice2MsgId);
        await until("draft sent", () => count(s.db, "drafts", "id = ? AND status = 'sent' AND decided_via = 'owner_zalo'", draft2.id) === 1);
        const toFriend = d.zalo.calls.filter((c) => c.method === "sendMessage" && c.args[1] !== CLOUD);
        assert.deepEqual(toFriend.map((c) => [c.args[1], (c.args[0] as { msg: string }).msg]), [[FRIEND_A, "Mai gặp nhé"]]);
        assert.equal(count(s.db, "send_attempts", "origin = 'owner_zalo' AND status = 'sent'"), 1);
      } finally {
        d.stop();
        await d.outcome;
      }
    } finally {
      s.done();
    }
  });

  test("draft review linking with send.dry_run omitted (defaults to true): daemon links Cloud from mobile note without posting notices", async () => {
    const s = await setup("sync:\n  enabled: false\nsend:\n  enabled: true\ncloud_review:\n  enabled: true\n");
    const CLOUD = "5148847111420578330";
    try {
      const d = await startDaemon(s.db, s.config, { cloudReviewPollMs: 5, cloudReviewCatchUpSettleMs: 0 });
      try {
        const accountId = one<{ id: number }>(s.db, "SELECT id FROM accounts").id;
        const ingest = new IngestPayloadUseCase(s.db, accountId);
        await until("link code", () => count(s.db, "cloud_review_state", "link_code IS NOT NULL") === 1);
        const code = one<{ link_code: string }>(s.db, "SELECT link_code FROM cloud_review_state").link_code;
        ingest.message(MessageMapper.fromZaloMessage(
          userMsg("8600792602649", { uidFrom: "0", idTo: CLOUD, dName: "Vinh", msgType: "webchat", content: `Zano ${code}`, ts: String(Date.now()) }),
          "listen",
          OWN_ID,
        ));
        await until("linked", () => count(s.db, "cloud_threads", "zalo_thread_id = ?", CLOUD) === 1);
        assert.equal(d.zalo.calls.filter((c) => c.method === "sendMessage").length, 0);
        new CloudThreadRepository(s.db).confirm(accountId, Date.now());
        const agent = await connectInMemory(testContext(s.db, s.config).ctx);
        const sent = await callTool(agent, "send_message", { conversation: String(conversationOf(s.db, FRIEND_A).id), text: "Chờ tắt chạy thử" });
        await agent.close();
        assert.equal(sent.data.status, "drafted");
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(d.zalo.calls.filter((c) => c.method === "sendMessage").length, 0, "dry_run keeps notices paused");
        assert.equal(count(s.db, "drafts", "cloud_notice_status = 'none'"), 1);
      } finally {
        d.stop();
        await d.outcome;
      }
    } finally {
      s.done();
    }
  });

  test("a phone sync queued by the config UI is run by the daemon over its own listener (ADR-0007 §5)", async () => {
    const s = await setup("sync:\n  enabled: false\n");
    try {
      const d = await startDaemon(s.db, s.config, { phoneSyncPollMs: 5 });
      try {
        const accountId = one<{ id: number }>(s.db, "SELECT id FROM accounts").id;
        const id = Number(s.db.prepare("INSERT INTO phone_sync_requests (account_id, since_ms, status, run_by, requested_at) VALUES (?, ?, 'queued', 'daemon', ?) RETURNING id")
          .get(accountId, Date.now() - 3 * 86_400_000, Date.now())?.id);
        await until("request served", () => count(s.db, "phone_sync_requests", "id = ? AND status = 'done'", id) === 1);
        assert.equal(d.zalo.count("syncMessages"), 1);
        assert.equal(d.zalo.listener.started, 1, "the daemon's own listener, not a second one");
        const row = one<{ result_json: string; pid: number; progress_json: string }>(s.db, "SELECT result_json, pid, progress_json FROM phone_sync_requests WHERE id = ?", id);
        assert.equal(row.pid, process.pid);
        // every conversation the phone sent is counted: stored, or apart when Zalo could not resolve its id (QA df55bfe #6)
        const result = JSON.parse(row.result_json) as { phone_conversations: number; phone_unresolved: number };
        assert.equal(typeof result.phone_unresolved, "number");
        assert.equal(result.phone_conversations + result.phone_unresolved, 2, row.result_json);
        // the daemon wrote where the run stood (ADR-0009), the paced id lookups included
        const progress = JSON.parse(row.progress_json) as { stage: string; idLookups: number; conversationsTotal: number };
        assert.equal(progress.stage, "saving");
        assert.equal(progress.idLookups, d.zalo.count("decryptGlobalID"));
        assert.equal(progress.conversationsTotal, 2);
      } finally {
        // a failed assertion must not leave the daemon running (the test would hang)
        d.stop();
        await d.outcome;
      }
    } finally {
      s.done();
    }
  });
});

describe("daemon webhook (notify.webhook_url)", () => {
  async function setup(url: string, extra = "") {
    const tmp = tempDir();
    fs.mkdirSync(path.join(tmp.dir, "data"), { recursive: true, mode: 0o700 });
    const yaml = `sync:\n  enabled: false\nnotify:\n  webhook_url: "${url}"\n  debounce_seconds: 5\n${extra}`;
    const config = loadTestConfig(tmp.dir, yaml);
    const db = fileDb(config);
    await seedArchive(db);
    const clock = { t: Date.now() };
    return { tmp, config, db, clock, webhookDeps: { now: () => clock.t, pollMs: 5 }, done: () => { db.close(); tmp.cleanup(); } };
  }

  test("a live message is notified by the daemon's own loop after the debounce window; lines never show the URL", async () => {
    const srv = await startWebhookServer();
    const s = await setup(srv.url);
    const lines: string[] = [];
    try {
      const d = await startDaemon(s.db, s.config, { webhookDeps: s.webhookDeps, log: LoggerAdapter.createLogger("debug", (l) => lines.push(l)) });
      d.zalo.listener.fire("message", userMsg("8300000000001", { content: "tin mới", ts: String(T0 + 9_000_000) }));
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(srv.received.length, 0, "inside the debounce window");
      s.clock.t += 5_000;
      await until("webhook delivered", () => srv.received.length === 1);
      assert.equal(srv.received[0]?.body.event, "zalo.messages");
      assert.equal(srv.received[0]?.body.new_message_count, 1);
      d.stop();
      assert.equal((await d.outcome).status, "stopped");
      assert.ok(lines.some((l) => /Webhook bật: http:\/\/127\.0\.0\.1:\d+\/\[REDACTED\]/.test(l)), "the start line shows the masked URL");
      assert.deepEqual(lines.filter((l) => l.includes(WEBHOOK_SECRET_PATH)), []);
    } finally {
      await srv.close();
      s.done();
    }
  });

  test("login fails at start (dead session): session_lost is delivered before run() gives up", async () => {
    const srv = await startWebhookServer();
    const s = await setup(srv.url);
    try {
      const connect = () => Promise.reject(new SessionExpiredError("phiên hết hạn", { reason: "login_failed" }));
      await assert.rejects(DaemonModule.run({ db: s.db, config: s.config, log: LoggerAdapter.silentLogger, connect, onStop: () => () => {}, webhookDeps: s.webhookDeps }),
        SessionExpiredError);
      assert.equal(srv.received.length, 1);
      assert.equal(srv.received[0]?.body.event, "zalo.session_lost");
      assert.equal(srv.received[0]?.body.reason, "login_failed");
      // a second start with the same dead session (a launchd restart): same incident, no second notification
      await assert.rejects(DaemonModule.run({ db: s.db, config: s.config, log: LoggerAdapter.silentLogger, connect, onStop: () => () => {}, webhookDeps: s.webhookDeps }));
      assert.equal(srv.received.length, 1);
      // a good login and connect closes the incident
      const d = await startDaemon(s.db, s.config, { webhookDeps: s.webhookDeps });
      await until("incident resolved", () => count(s.db, "session_incidents", "resolved_at IS NULL") === 0);
      d.stop();
      await d.outcome;
    } finally {
      await srv.close();
      s.done();
    }
  });

  test("Zalo Web opened elsewhere (3000): session_lost goes out before the daemon returns", async () => {
    const srv = await startWebhookServer();
    const s = await setup(srv.url);
    try {
      const d = await startDaemon(s.db, s.config, { webhookDeps: s.webhookDeps });
      await until("connected", () => d.zalo.listener.started === 1);
      d.zalo.listener.drop(3000);
      const outcome = await d.outcome;
      assert.equal(outcome.status === "stopped" ? outcome.summary?.stopReason : null, "duplicate_connection");
      assert.equal(srv.received.length, 1, "delivered before run() resolved");
      assert.equal(srv.received[0]?.body.reason, "duplicate_connection");
    } finally {
      await srv.close();
      s.done();
    }
  });

  test("Zalo unreachable at login (no network yet) is not a session loss: no incident, no notification, the error ends the run (review 4)", async () => {
    const srv = await startWebhookServer();
    const s = await setup(srv.url);
    try {
      const connect = () => Promise.reject(new LoginUnavailableError("Không kết nối được tới Zalo để đăng nhập"));
      await assert.rejects(DaemonModule.run({ db: s.db, config: s.config, log: LoggerAdapter.silentLogger, connect, onStop: () => () => {}, webhookDeps: s.webhookDeps }),
        LoginUnavailableError);
      assert.equal(count(s.db, "session_incidents"), 0);
      assert.equal(count(s.db, "webhook_deliveries"), 0);
      assert.equal(srv.received.length, 0);
    } finally {
      await srv.close();
      s.done();
    }
  });

  test("Zalo unreachable run after run: counted across runs; past 15 runs one login_unavailable incident, notified once; a good login resets it (review round 2, 1)", async () => {
    const srv = await startWebhookServer();
    const s = await setup(srv.url);
    try {
      const connect = () => Promise.reject(new LoginUnavailableError("Không kết nối được tới Zalo để đăng nhập (HTTP 429)"));
      const runOnce = () => assert.rejects(DaemonModule.run({ db: s.db, config: s.config, log: LoggerAdapter.silentLogger, connect, onStop: () => () => {}, webhookDeps: s.webhookDeps }),
        LoginUnavailableError);
      for (let i = 1; i <= 14; i++) await runOnce();
      assert.equal(one<{ failures: number }>(s.db, "SELECT failures FROM login_unavailable_streak").failures, 14);
      assert.equal(count(s.db, "session_incidents"), 0, "below the threshold: nothing reported");
      assert.equal(srv.received.length, 0);
      await runOnce(); // the 15th run in a row
      assert.equal(count(s.db, "session_incidents", "reason = 'login_unavailable' AND resolved_at IS NULL"), 1);
      assert.equal(srv.received.length, 1);
      assert.equal(srv.received[0]?.body.event, "zalo.session_lost");
      assert.equal(srv.received[0]?.body.reason, "login_unavailable");
      await runOnce();
      await runOnce();
      assert.equal(count(s.db, "session_incidents"), 1, "one incident for the whole outage");
      assert.equal(srv.received.length, 1, "notified once");
      // Zalo reachable again: the streak ends at the login, the incident when the listener connects
      const d = await startDaemon(s.db, s.config, { webhookDeps: s.webhookDeps });
      await until("incident resolved", () => count(s.db, "session_incidents", "resolved_at IS NULL") === 0);
      assert.equal(count(s.db, "login_unavailable_streak"), 0);
      d.stop();
      await d.outcome;
      await runOnce();
      assert.equal(one<{ failures: number }>(s.db, "SELECT failures FROM login_unavailable_streak").failures, 1, "counting starts over");
    } finally {
      await srv.close();
      s.done();
    }
  });

  test("Zalo unreachable under launchd: the run waits out a backoff that grows with the streak, holds the notification meanwhile, and SIGTERM ends the wait (review round 2, 1)", async () => {
    const srv = await startWebhookServer();
    const s = await setup(srv.url);
    try {
      const connect = () => Promise.reject(new LoginUnavailableError("Không kết nối được tới Zalo để đăng nhập"));
      const waits: number[] = [];
      // instant waits for the first runs (each recorded), so the streak grows quickly
      const fast = (ms: number) => { waits.push(ms); return Promise.resolve(); };
      const clock = { t: Date.now() };
      const base = { db: s.db, config: s.config, log: LoggerAdapter.silentLogger, connect, onStop: () => () => {}, webhookDeps: s.webhookDeps, loginBackoff: true, now: () => clock.t };
      for (let i = 0; i < 5; i++) {
        await assert.rejects(DaemonModule.run({ ...base, sleep: fast }), LoginUnavailableError);
        clock.t += waits.at(-1) ?? 0;
      }
      assert.deepEqual(waits, [60_000, 120_000, 300_000, 600_000, 900_000], "1, 2, 5, 10, 15 min");
      assert.equal(count(s.db, "session_incidents"), 0, "28 min in: not reported yet");
      srv.replies.push({ status: 503 }, { status: 503 }, { status: 503 }, { status: 503 });
      // the 6th run, 33 min in: reported; it waits 15 min (a wait that only SIGTERM ends here) and
      // retries the notification meanwhile
      let stop: () => void = () => {};
      const never = (ms: number) => { waits.push(ms); return new Promise<void>(() => {}); };
      const started = Date.now();
      const run = DaemonModule.run({ ...base, sleep: never, onStop: (fn) => { stop = fn; return () => {}; } });
      await until("waiting", () => waits.length === 6);
      assert.equal(waits[5], 900_000);
      assert.equal(count(s.db, "session_incidents", "reason = 'login_unavailable'"), 1);
      stop(); // SIGTERM
      await assert.rejects(run, LoginUnavailableError);
      assert.ok(Date.now() - started < 3000, "SIGTERM ends the wait at once");
      assert.ok(srv.received.length >= 1, "the notification was attempted while waiting");
    } finally {
      await srv.close();
      s.done();
    }
  });

  test("Zalo Web opened elsewhere (3000) while the receiver is down: the daemon stays until session_lost is delivered, then returns (QA D1)", async () => {
    const srv = await startWebhookServer();
    const s = await setup(srv.url);
    try {
      // the backoff waits move the test clock instead of real time
      const webhookDeps = { ...s.webhookDeps, sleep: (ms: number) => { s.clock.t += ms; return Promise.resolve(); } };
      const d = await startDaemon(s.db, s.config, { webhookDeps });
      await until("connected", () => d.zalo.listener.started === 1);
      for (let i = 0; i < 6; i++) srv.replies.push({ status: 503 });
      d.zalo.listener.drop(3000);
      const outcome = await d.outcome;
      assert.equal(outcome.status === "stopped" ? outcome.summary?.stopReason : null, "duplicate_connection");
      assert.equal(srv.received.length, 7, "4 quick attempts, then retries with backoff until the receiver answered 200");
      assert.equal(one<{ status: string }>(s.db, "SELECT status FROM webhook_deliveries WHERE event = 'zalo.session_lost'").status, "delivered");
    } finally {
      await srv.close();
      s.done();
    }
  });

  test("Zalo Web opened elsewhere (3000) with the receiver down for good: SIGTERM ends the wait at once and the row stays pending (QA D1)", async () => {
    const down = await closedPort();
    const s = await setup(`http://127.0.0.1:${down}${WEBHOOK_SECRET_PATH}`);
    try {
      const sleeps = { n: 0 };
      const webhookDeps = { ...s.webhookDeps, sleep: (ms: number, signal?: AbortSignal) => {
        sleeps.n++;
        s.clock.t += ms;
        return new Promise<void>((r) => {
          const t = setTimeout(r, 5);
          signal?.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true });
        });
      } };
      const d = await startDaemon(s.db, s.config, { webhookDeps });
      await until("connected", () => d.zalo.listener.started === 1);
      d.zalo.listener.drop(3000);
      await until("holding", () => sleeps.n >= 5);
      d.stop(); // the hold's stop handler (SIGTERM)
      const outcome = await d.outcome;
      assert.equal(outcome.status, "stopped");
      assert.equal(one<{ status: string }>(s.db, "SELECT status FROM webhook_deliveries WHERE event = 'zalo.session_lost'").status, "pending");
    } finally {
      s.done();
    }
  });

  test("Zalo Web opened elsewhere (3000): the HTTP MCP is closed before the daemon holds for session_lost (review round 2, nit)", async () => {
    const down = await closedPort();
    const s = await setup(`http://127.0.0.1:${down}${WEBHOOK_SECRET_PATH}`);
    try {
      const sleeps = { n: 0 };
      const webhookDeps = { ...s.webhookDeps, sleep: (ms: number, signal?: AbortSignal) => {
        sleeps.n++;
        s.clock.t += ms;
        return new Promise<void>((r) => {
          const t = setTimeout(r, 5);
          signal?.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true });
        });
      } };
      const config: ResolvedConfig = { ...s.config, http: { ...s.config.http, enabled: true, port: 0, token: TOKEN } };
      const d = await startDaemon(s.db, config, { webhookDeps });
      const url = d.http()?.url;
      assert.ok(url);
      const ping = () => fetch(url, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}` } }).then(() => "answered", () => "refused");
      assert.equal(await ping(), "answered", "HTTP MCP is up while the session lives");
      await until("connected", () => d.zalo.listener.started === 1);
      d.zalo.listener.drop(3000);
      await until("holding", () => sleeps.n >= 5);
      assert.equal(await ping(), "refused", "nothing answers for a dead session while the daemon holds");
      d.stop();
      assert.equal((await d.outcome).status, "stopped");
    } finally {
      s.done();
    }
  });

  test("listener kicked (3003 KICKOUT_BY_WORKER, then 1006 at every connect): the daemon keeps running with growing delays, notifies listener_kicked once, and recovers by itself", async () => {
    const srv = await startWebhookServer();
    const s = await setup(srv.url);
    const lines: string[] = [];
    try {
      const timers: Array<{ fn: () => void; ms: number }> = [];
      const listenerDeps = {
        now: () => s.clock.t, random: () => 0.999999,
        schedule: (fn: () => void, ms: number) => {
          timers.push({ fn, ms });
          return setTimeout(() => {}, 0);
        },
      };
      const d = await startDaemon(s.db, s.config, { webhookDeps: s.webhookDeps, listenerDeps, log: LoggerAdapter.createLogger("info", (l) => lines.push(l)) });
      let settled = false;
      void d.outcome.then(() => { settled = true; });
      await until("connected", () => d.zalo.listener.started === 1);
      const stableMs = s.config.listener.stableMs;
      const reconnects = () => timers.filter((t) => t.ms !== stableMs);
      // the 2026-12-10 log: 3003 while connected, zca-js reconnects by itself, then Zalo closes every connect with 1006
      d.zalo.listener.dropRightAfterConnect = 1006;
      d.zalo.listener.dropAndRetry(3003, "KICKOUT_BY_WORKER");
      await until("first reconnect scheduled", () => reconnects().length === 1);
      for (let i = 0; i < 4; i++) {
        reconnects()[i]?.fn();
        await until(`reconnect ${i + 2} scheduled`, () => reconnects().length === i + 2);
      }
      assert.deepEqual(reconnects().map((t) => t.ms), [5_000, 10_000, 20_000, 40_000, 80_000], "no longer 5 s forever");
      await until("listener_kicked delivered", () => srv.received.length === 1);
      assert.equal(srv.received[0]?.body.event, "zalo.session_lost");
      assert.equal(srv.received[0]?.body.reason, "listener_kicked");
      assert.equal(count(s.db, "session_incidents", "resolved_at IS NULL AND reason = 'listener_kicked'"), 1);
      assert.ok(lines.some((l) => /Đóng phiên Zalo Web đó/.test(l)), "the log tells the owner to close the other Zalo Web session");
      assert.equal(settled, false, "the daemon does not exit: launchd would only log in again");

      // the owner closed the other Zalo Web: the next reconnect stays up for stable_seconds
      d.zalo.listener.dropRightAfterConnect = null;
      reconnects()[4]?.fn();
      await until("connected again", () => d.zalo.listener.running);
      assert.equal(count(s.db, "session_incidents", "resolved_at IS NULL"), 1, "a connect alone does not end it");
      s.clock.t += stableMs;
      timers.filter((t) => t.ms === stableMs).at(-1)?.fn();
      assert.equal(count(s.db, "session_incidents", "resolved_at IS NULL"), 0);
      assert.equal(srv.received.length, 1, "notified once for the whole spell");
      d.stop();
      const outcome = await d.outcome;
      assert.equal(outcome.status === "stopped" ? outcome.summary?.stopReason : null, "signal");
    } finally {
      await srv.close();
      s.done();
    }
  });

  test("a daemon that does not get the listener lease never delivers", async () => {
    const srv = await startWebhookServer();
    const s = await setup(srv.url);
    try {
      // something waiting in the outbox, and the listener held by a live `listen` elsewhere
      s.db.prepare(`INSERT INTO webhook_deliveries (delivery_id, target_id, event, payload_json, status, next_attempt_at, created_at, updated_at)
        VALUES ('zalo.session_lost:99', 'config', 'zalo.session_lost', '{}', 'pending', 0, ?, ?)`).run(Date.now(), Date.now());
      const holder = new ListenerLeaseRepository(s.db);
      const acc = one<{ id: number }>(s.db, "SELECT id FROM accounts LIMIT 1").id;
      assert.equal(holder.acquire(acc, holder.newHolder("listen")).acquired, true);
      const blocked = await DaemonModule.run({ db: s.db, config: s.config, log: LoggerAdapter.silentLogger, connect: async () => new FakeZaloClient(), onStop: () => () => {}, webhookDeps: s.webhookDeps });
      assert.equal(blocked.status, "blocked");
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(srv.received.length, 0);
    } finally {
      await srv.close();
      s.done();
    }
  });

  test("stdio MCP processes never deliver, and get_sync_status shows the outbox with the URL masked", async () => {
    const srv = await startWebhookServer();
    const s = await setup(srv.url);
    const eventLog = path.join(s.tmp.dir, "events.jsonl");
    let client: Client | null = null;
    try {
      // a due delivery and a due batch, as a daemon that died would leave them
      const t = Date.now() - 3_600_000;
      s.db.prepare(`INSERT INTO webhook_deliveries (delivery_id, target_id, event, payload_json, status, next_attempt_at, created_at, updated_at)
        VALUES ('zalo.session_lost:98', 'config', 'zalo.session_lost', '{}', 'pending', 0, ?, ?)`).run(t, t);
      const conv = one<{ id: number; account_id: number }>(s.db, "SELECT id, account_id FROM conversations LIMIT 1");
      s.db.prepare(`INSERT INTO notification_batches (conversation_id, account_id, notified_through_at, pending_count, first_message_id, last_message_id,
        last_sent_at, first_seen_at, last_seen_at, updated_at) VALUES (?, ?, 0, 1, 1, 1, ?, ?, ?, ?)`).run(conv.id, conv.account_id, t, t, t, t);
      const transport = new StdioClientTransport({
        command: process.execPath, args: [CHILD], stderr: "pipe", cwd: s.tmp.dir,
        env: { PATH: process.env.PATH ?? "", HOME: s.tmp.dir, ZANO_RELAY_CONFIG: path.join(s.tmp.dir, "config.yaml"), PZ_EVENT_LOG: eventLog },
      });
      let stderr = "";
      transport.stderr?.on("data", (c: Buffer) => { stderr += c.toString("utf8"); });
      client = new Client({ name: "agent", version: "1.0.0" });
      await client.connect(transport);
      const st = await callTool(client, "get_sync_status");
      const w = st.data.webhook as { enabled: boolean; url: string; deliveries: { pending: number }; open_batches: number };
      assert.equal(w.enabled, true);
      assert.equal(w.url, `http://127.0.0.1:${srv.port}/…cdef`);
      assert.equal(w.deliveries.pending, 1);
      assert.equal(w.open_batches, 1);
      await callTool(client, "sync_now", { scope: "groups", wait_seconds: 20 });
      await new Promise((r) => setTimeout(r, 1500));
      assert.equal(srv.received.length, 0, "a stdio process never delivers");
      assert.equal(count(s.db, "webhook_deliveries", "status = 'pending'"), 1);
      assert.doesNotMatch(JSON.stringify(st.data) + stderr, /S3CRET|hooks\/automation/);
    } finally {
      await client?.close();
      await srv.close();
      s.done();
    }
  });
});
