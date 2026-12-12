import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { UiModule, type UiServer } from "../../../../../../src/bootstrap/ui_module.ts";
import { DatabaseAdapter, type Db } from "../../../../../../src/core/database/database_adapter.ts";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { MigrationAdapter } from "../../../../../../src/core/database/migration_adapter.ts";
import { CreateDraftUseCase } from "../../../../../../src/domains/messaging/drafts/usecases/create_draft_usecase.ts";
import { FRIEND_B, GROUP_ID, OWN_ID, userMsg } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { one } from "../../../../../support/database_fixture.ts";
import { conversationOf } from "../../../../../support/draft_fixture.ts";
import { isolatedHome, writeConfig } from "../../../../../support/home_fixture.ts";
import { seedArchive } from "../../../../../support/mcp_fixture.ts";
import { FakeZaloClient } from "../../../../../support/zalo_client_fake.ts";

const { home } = isolatedHome();
const DATA_DIR = path.join(home, ".local", "share", "zano-relay");
const DB_FILE = path.join(DATA_DIR, "zano-relay.db");
// the owner's live setup before per-conversation modes: one name in the allowlist, imported once on the first read
writeConfig(path.join(home, ".config", "zano-relay", "config.yaml"),
  ["send:", "  enabled: false", "  dry_run: false", '  allowlist: ["Nguyễn Văn Đạt"]', "  per_minute: 2", "  per_hour: 5"].join("\n"));

interface Json { readonly [key: string]: Json }
const str = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v) ?? "");
interface Reply { status: number; body: string; json: Json }
type Row = { conversation_id: number; name: string; mode: string; group_trigger: string | null; is_explicit: boolean; is_hidden_from_mcp: boolean; version: number | null; is_owner_cloud: boolean; thread_type: string };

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

async function seed(): Promise<{ bich: number; group: number; draftId: number }> {
  const db = DatabaseAdapter.openDatabase(DB_FILE);
  try {
    MigrationAdapter.migrate(db);
    // a note to self: the owner's own "Cloud của tôi"
    await seedArchive(db, [userMsg("8000000000301", { uidFrom: "0", idTo: OWN_ID, content: "ghi chú", ts: String(Date.now() - 60_000) })]);
    const bich = conversationOf(db, FRIEND_B);
    const draft = new CreateDraftUseCase(db).execute({ conversation: bich, text: "Dạ em nhận rồi", mentions: [], quote: null, inResponseTo: null, reason: "r", clientLabel: null });
    return { bich: bich.id, group: conversationOf(db, GROUP_ID).id, draftId: draft.id };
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

test("Quyền gửi on the page: the allowlist imported on first read, filters and paging, set by version, Chặn discards drafts, hide, back to default, history, defaults", async () => {
  const { bich, group, draftId } = await seed();
  const server = await start();
  const api = (method: string, p: string, body?: unknown) => call(server.port, method, `/instances/default${p}`, method === "GET" || method === "DELETE" ? {} : { body: body ?? {} });
  const rows = (r: Reply): Row[] => r.json.items as unknown as Row[];
  try {
    const all = await api("GET", "/conversations");
    assert.equal(all.status, 200, all.body);
    const byName = new Map(rows(all).map((r) => [r.name, r]));
    assert.deepEqual(pickRow(byName.get("Nguyễn Văn Đạt")), { mode: "auto_send", is_explicit: true, version: 1, group_trigger: null, is_hidden_from_mcp: false }, "imported from the allowlist");
    assert.deepEqual(pickRow(byName.get("Trần Thị Bích")), { mode: "draft_only", is_explicit: false, version: null, group_trigger: null, is_hidden_from_mcp: false });
    assert.deepEqual(pickRow(byName.get("Gia đình 🏡")), { mode: "draft_only", is_explicit: false, version: null, group_trigger: "mention_only", is_hidden_from_mcp: false });
    assert.equal(rows(all).find((r) => r.is_owner_cloud)?.thread_type, "user", "the owner's Cloud is marked");
    assert.equal(Number(all.json.total), rows(all).length);

    assert.deepEqual(rows(await api("GET", "/conversations?mode=auto_send")).map((r) => r.name), ["Nguyễn Văn Đạt"]);
    assert.ok(rows(await api("GET", "/conversations?thread_type=group")).every((r) => r.thread_type === "group"));
    assert.deepEqual(rows(await api("GET", "/conversations?query=bich")).map((r) => r.name), ["Trần Thị Bích"], "accents ignored");
    const first = await api("GET", "/conversations?limit=1");
    assert.equal(rows(first).length, 1);
    assert.equal(first.json.next_cursor, "1");
    assert.equal((await api("GET", "/conversations?mode=sometimes")).status, 422);

    // Chặn: saved with the version the page read (none), the conversation's pending draft discarded
    const blocked = await api("PUT", `/conversations/${bich}/policy`, { version: null, mode: "blocked" });
    assert.equal(blocked.status, 200, blocked.body);
    assert.deepEqual([blocked.json.mode, blocked.json.version, blocked.json.discarded_draft_count] as unknown[], ["blocked", 1, 1]);
    withDb((db) => assert.deepEqual({ ...one<Record<string, unknown>>(db, "SELECT status, discard_reason FROM drafts WHERE id = ?", draftId) }, { status: "discarded", discard_reason: "blocked" }));
    const stale = await api("PUT", `/conversations/${bich}/policy`, { version: null, mode: "auto_send" });
    assert.deepEqual([stale.status, stale.json.error?.code] as unknown[], [409, "version_conflict"]);

    for (const [body, why] of [[{ version: 1 }, "nothing to change"], [{ version: 1, group_trigger: "needs_answer" }, "a trigger on a 1-1 chat"], [{ mode: "blocked" }, "version missing"], [{ version: 1, mode: "auto_send", extra: 1 }, "unknown field"]] as const) {
      const r = await api("PUT", `/conversations/${bich}/policy`, body);
      assert.equal(r.status, 422, `${why}: ${r.body}`);
    }
    assert.equal((await api("PUT", "/conversations/99999/policy", { version: null, mode: "blocked" })).status, 404);
    const cross = await call(server.port, "PUT", `/instances/default/conversations/${bich}/policy`, { body: { version: 1, mode: "auto_send" }, headers: { origin: "https://evil.example" } });
    assert.equal(cross.status, 403);

    // Ẩn khỏi agent and the group trigger, independent of the mode
    const hidden = await api("PUT", `/conversations/${group}/policy`, { version: null, is_hidden_from_mcp: true, group_trigger: "needs_answer" });
    assert.deepEqual([hidden.json.is_hidden_from_mcp, hidden.json.group_trigger, hidden.json.is_trigger_explicit, hidden.json.mode] as unknown[], [true, "needs_answer", true, "draft_only"]);
    assert.deepEqual(rows(await api("GET", "/conversations?is_hidden_from_mcp=true")).map((r) => r.conversation_id), [group]);

    // back to the defaults
    assert.equal((await api("DELETE", `/conversations/${bich}/policy?version=7`)).status, 409);
    assert.equal((await api("DELETE", `/conversations/${bich}/policy?version=1`)).status, 204);
    assert.deepEqual(pickRow(rows(await api("GET", "/conversations?query=bich"))[0]), { mode: "draft_only", is_explicit: false, version: null, group_trigger: null, is_hidden_from_mcp: false });

    const history = await api("GET", "/policy-changes?limit=3");
    const items = history.json.items as unknown as Array<{ target_label: string; changed_by: string; before: unknown; after: unknown; subject: string }>;
    assert.deepEqual(items.map((c) => [c.target_label, c.changed_by]), [["Trần Thị Bích", "owner_ui"], ["Gia đình 🏡", "owner_ui"], ["Trần Thị Bích", "owner_ui"]]);
    assert.deepEqual(items[0]?.after, null);
    const older = await api("GET", `/policy-changes?limit=10&cursor=${str(history.json.next_cursor)}`);
    assert.deepEqual((older.json.items as unknown as Array<{ changed_by: string; subject: string }>).map((c) => [c.subject, c.changed_by]),
      [["conversation_policy", "import"], ["send_policy_defaults", "import"]]);

    // the defaults, by version
    const settings = await api("GET", "/send-settings");
    assert.deepEqual([settings.json.source, settings.json.version, settings.json.default_user_mode, settings.json.updated_by] as unknown[], ["database", 1, "draft_only", "import"]);
    const changed = await api("PUT", "/send-settings", { version: 1, default_user_mode: "blocked" });
    assert.equal(changed.status, 200, changed.body);
    assert.deepEqual([changed.json.version, changed.json.default_user_mode, changed.json.default_group_mode, changed.json.is_send_enabled] as unknown[], [2, "blocked", "draft_only", false]);
    assert.equal((await api("PUT", "/send-settings", { version: 1, default_group_mode: "auto_send" })).json.error?.code, "version_conflict");
    assert.equal(rows(await api("GET", "/conversations?query=bich"))[0]?.mode, "blocked", "a conversation without its own mode follows");
  } finally {
    await server.close();
  }
});

function pickRow(r: Row | undefined): Record<string, unknown> {
  return { mode: r?.mode, is_explicit: r?.is_explicit, version: r?.version, group_trigger: r?.group_trigger, is_hidden_from_mcp: r?.is_hidden_from_mcp };
}

function withDb<T>(fn: (db: Db) => T): T {
  const db = DatabaseAdapter.openDatabase(DB_FILE);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}
