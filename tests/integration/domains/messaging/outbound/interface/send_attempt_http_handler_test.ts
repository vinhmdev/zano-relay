import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { UiModule, type UiServer } from "../../../../../../src/bootstrap/ui_module.ts";
import { DatabaseAdapter } from "../../../../../../src/core/database/database_adapter.ts";
import { MigrationAdapter } from "../../../../../../src/core/database/migration_adapter.ts";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { SendAttemptRepository } from "../../../../../../src/domains/messaging/outbound/adapters/send_attempt_repository.ts";
import type { SendAttemptInput } from "../../../../../../src/domains/messaging/outbound/models/send_attempt_model.ts";
import { FRIEND_A, FRIEND_B } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { conversationOf } from "../../../../../support/draft_fixture.ts";
import { isolatedHome, writeConfig } from "../../../../../support/home_fixture.ts";
import { seedArchive } from "../../../../../support/mcp_fixture.ts";
import { FakeZaloClient } from "../../../../../support/zalo_client_fake.ts";

const { home } = isolatedHome();
const DB_FILE = path.join(home, ".local", "share", "zano-relay", "zano-relay.db");
writeConfig(path.join(home, ".config", "zano-relay", "config.yaml"), "send:\n  enabled: false\n");

interface Json { readonly [key: string]: Json }
interface Reply { status: number; body: string; json: Json }
type Row = { id: number; action: string; status: string; origin: string; conversation_id: number | null; reason: string | null; draft_id: number | null; request: Record<string, unknown>; created_at: number; finished_at: number | null };

function call(port: number, method: string, p: string, o: { body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply> {
  const payload = o.body === undefined ? undefined : JSON.stringify(o.body);
  const headers: Record<string, string> = {
    host: `127.0.0.1:${port}`,
    ...(method !== "GET" ? { origin: `http://127.0.0.1:${port}`, "sec-fetch-site": "same-origin", "content-type": "application/json" } : {}),
    ...(payload !== undefined ? { "content-length": String(Buffer.byteLength(payload)) } : {}),
    ...o.headers,
  };
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: `/api/v1${p}`, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        let json = {} as Json;
        try { json = JSON.parse(body) as Json; } catch { /* not JSON */ }
        resolve({ status: res.statusCode ?? 0, body, json });
      });
    });
    req.on("error", reject);
    req.end(payload);
  });
}

const NOON = Date.parse("2026-12-15T05:00:00Z");

/** Six attempts, one minute apart: every origin and every outcome the page has to name. */
async function seed(): Promise<{ dat: number; bich: number; ids: number[] }> {
  const db = DatabaseAdapter.openDatabase(DB_FILE);
  try {
    MigrationAdapter.migrate(db);
    await seedArchive(db);
    const dat = conversationOf(db, FRIEND_A);
    const bich = conversationOf(db, FRIEND_B);
    let t = NOON;
    const log = new SendAttemptRepository(db, () => t);
    const input = (over: Partial<SendAttemptInput>): SendAttemptInput => ({
      accountId: null, action: "send_message", conversationId: dat.id, threadType: "user", zaloThreadId: FRIEND_A, targetLabel: "Nguyễn Văn Đạt", messageId: null, request: { text: "Chào anh" }, ...over,
    });
    const sent = (over: Partial<SendAttemptInput>): number => {
      const r = log.reserve(input(over), { perMinute: 99, perHour: 99 });
      assert.ok(r.ok);
      log.finish(r.attemptId, "sent", { resultMsgId: "8000000000901" });
      return r.attemptId;
    };
    const steps: Array<() => number> = [
      () => log.record(input({}), "dry_run"),
      () => log.record(input({ conversationId: bich.id, zaloThreadId: FRIEND_B, targetLabel: "Trần Thị Bích" }), "refused", "blocked: hội thoại này đang Chặn"),
      () => sent({ origin: "owner_ui", action: "send_image", request: { text: "", image: "/tmp/a.png" } }),
      () => sent({ origin: "owner_zalo" }),
      () => sent({ origin: "system", conversationId: null, targetLabel: "Cloud của tôi" }),
      () => { const r = log.reserve(input({}), { perMinute: 99, perHour: 99 }); assert.ok(r.ok); return r.attemptId; },
    ];
    const ids = steps.map((step) => { t += 60_000; return step(); });
    return { dat: dat.id, bich: bich.id, ids };
  } finally {
    db.close();
  }
}

async function start(): Promise<UiServer> {
  return UiModule.startServer({
    firstInstance: "default", startInstance: null, globals: {}, port: 0, log: LoggerAdapter.silentLogger, connect: async () => new FakeZaloClient(),
    launchdJobState: async () => ({ loaded: false, running: false, pid: null }), kickstart: async () => ({ code: 0 }),
    uiDir: path.join(home, "no-ui"), home,
    agentApps: { home, env: { PATH: "" }, nodePath: "/usr/local/bin/node", binDirs: [], applicationDirs: [], listOrcaBots: () => Promise.resolve([]) },
  });
}

test("Nhật ký gửi on the page: every attempt newest first with who asked and how it ended; filters combine; pages do not overlap; bad filters are refused", async () => {
  const { bich, ids } = await seed();
  const [dryRun, refused, image, viaZalo, system, pending] = ids as [number, number, number, number, number, number];
  const server = await start();
  const list = async (query = ""): Promise<{ status: number; rows: Row[]; next: string | null; body: string }> => {
    const r = await call(server.port, "GET", `/instances/default/send-attempts${query}`);
    return { status: r.status, rows: (r.json.items ?? []) as unknown as Row[], next: r.json.next_cursor as unknown as string | null, body: r.body };
  };
  const idsOf = async (query: string): Promise<number[]> => (await list(query)).rows.map((r) => r.id);
  try {
    const all = await list();
    assert.equal(all.status, 200, all.body);
    assert.deepEqual(all.rows.map((r) => [r.id, r.origin, r.status]), [
      [pending, "mcp", "pending"], [system, "system", "sent"], [viaZalo, "owner_zalo", "sent"], [image, "owner_ui", "sent"], [refused, "mcp", "refused"], [dryRun, "mcp", "dry_run"],
    ]);
    assert.equal(all.next, null);
    const denied = all.rows.find((r) => r.id === refused);
    assert.equal(denied?.conversation_id, bich);
    assert.match(denied?.reason ?? "", /đang Chặn/);
    assert.deepEqual(denied?.request, { text: "Chào anh" });
    assert.equal(denied?.created_at, NOON + 120_000);
    assert.equal(all.rows[0]?.finished_at, null);

    assert.deepEqual(await idsOf("?status=sent"), [system, viaZalo, image]);
    assert.deepEqual(await idsOf("?status=sent&origin=owner_ui"), [image]);
    assert.deepEqual(await idsOf("?action=send_image"), [image]);
    assert.deepEqual(await idsOf(`?conversation_id=${bich}`), [refused]);
    assert.deepEqual(await idsOf("?conversation_id=99999"), []);

    const first = await list("?limit=4");
    assert.deepEqual(first.rows.map((r) => r.id), [pending, system, viaZalo, image]);
    const second = await list(`?limit=4&cursor=${first.next ?? ""}`);
    assert.deepEqual(second.rows.map((r) => r.id), [refused, dryRun]);
    assert.equal(second.next, null);
    // a full last page must not promise another one
    assert.equal((await list("?limit=6")).next, null);

    for (const query of ["?status=drafted", "?origin=me", "?action=login", "?limit=0", "?limit=201", "?cursor=abc", "?conversation_id=x", "?extra=1"]) assert.equal((await list(query)).status, 422, query);
    assert.equal((await call(server.port, "GET", "/instances/default/send-attempts", { headers: { host: "evil.example" } })).status, 403);
  } finally {
    await server.close();
  }
});
