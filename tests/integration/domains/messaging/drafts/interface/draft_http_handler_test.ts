import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { UiModule, type UiServer } from "../../../../../../src/bootstrap/ui_module.ts";
import { DatabaseAdapter, type Db } from "../../../../../../src/core/database/database_adapter.ts";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { MigrationAdapter } from "../../../../../../src/core/database/migration_adapter.ts";
import { CreateDraftUseCase } from "../../../../../../src/domains/messaging/drafts/usecases/create_draft_usecase.ts";
import { GetMessageUseCase, MessageMapper } from "../../../../../../src/domains/messaging/messages/index.ts";
import { IngestPayloadUseCase } from "../../../../../../src/domains/sync/ingest/index.ts";
import { FRIEND_A, GROUP_ID, groupMsg, OWN_ID } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { count, one } from "../../../../../support/database_fixture.ts";
import { conversationOf } from "../../../../../support/draft_fixture.ts";
import { isolatedHome, writeConfig } from "../../../../../support/home_fixture.ts";
import { seedArchive } from "../../../../../support/mcp_fixture.ts";
import { FakeZaloClient } from "../../../../../support/zalo_client_fake.ts";

const { home } = isolatedHome();
const DATA_DIR = path.join(home, ".local", "share", "zano-relay");
const DB_FILE = path.join(DATA_DIR, "zano-relay.db");
// the agents' gates closed: sending OFF and an empty allowlist; real sends (no dry run) at the owner's live limits
writeConfig(path.join(home, ".config", "zano-relay", "config.yaml"),
  ["send:", "  enabled: false", "  dry_run: false", "  allowlist: []", "  per_minute: 2", "  per_hour: 5"].join("\n"));

interface Json { readonly [key: string]: Json }
interface Reply { status: number; body: string; json: Json }
const str = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v) ?? "");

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

async function seed(): Promise<{ accountId: number; draftIds: number[] }> {
  const db = DatabaseAdapter.openDatabase(DB_FILE);
  try {
    MigrationAdapter.migrate(db);
    // a group message from a minute ago that tags the owner: in a mention_only group (the default) it anchors a draft
    const tag = groupMsg("8000000000199", { uidFrom: FRIEND_A, content: "@Chủ Tài Khoản tối nay về không?", ts: String(Date.now() - 60_000), mentions: [{ uid: OWN_ID, pos: 0, len: 14, type: 0 }] });
    const accountId = await seedArchive(db, [tag]);
    const create = new CreateDraftUseCase(db);
    const base = { mentions: [], quote: null, inResponseTo: null, reason: "agent: trả lời lời mời", clientLabel: "test-agent" };
    const anchor = new GetMessageUseCase(db).execute("8000000000199");
    if (anchor.status !== "found") throw new Error("no anchor");
    const a = create.execute({ ...base, conversation: conversationOf(db, FRIEND_A), text: "Hẹn 7h nhé" });
    const b = create.execute({ ...base, conversation: conversationOf(db, GROUP_ID), text: "Dạ con về ạ", inResponseTo: anchor.value });
    const c = create.execute({ ...base, conversation: conversationOf(db, FRIEND_A), text: "Thêm một nháp" });
    return { accountId, draftIds: [a.id, b.id, c.id] };
  } finally {
    db.close();
  }
}

async function start(connect: () => Promise<FakeZaloClient>): Promise<UiServer> {
  return UiModule.startServer({
    firstInstance: "default", startInstance: null, globals: {}, port: 0, log: LoggerAdapter.silentLogger, connect,
    launchdJobState: async () => ({ loaded: false, running: false, pid: null }), kickstart: async () => ({ code: 0 }),
    uiDir: path.join(home, "no-ui"), home,
    agentApps: { home, env: { PATH: "" }, nodePath: "/usr/local/bin/node", binDirs: [], applicationDirs: [], listOrcaBots: () => Promise.resolve([]) },
  });
}

const withDb = <T>(fn: (db: Db) => T): T => {
  const db = DatabaseAdapter.openDatabase(DB_FILE);
  try {
    return fn(db);
  } finally {
    db.close();
  }
};

test("Nháp on the page: count on status and instances, list and detail, the owner sends (switch off, draft_only), edits, discards; versions, staleness and limits hold", async () => {
  const { accountId, draftIds } = await seed();
  const [a = 0, b = 0, c = 0] = draftIds;
  const client = new FakeZaloClient();
  const server = await start(async () => client);
  const api = (method: string, p: string, body?: unknown) => call(server.port, method, `/instances/default${p}`, method === "GET" ? {} : { body: body ?? {} });
  try {
    const status = await api("GET", "/status");
    assert.equal(status.json?.is_draft_feature_ready, true);
    assert.equal(status.json?.pending_draft_count, 3);
    assert.equal((await call(server.port, "GET", "/instances")).json?.instances?.[0]?.pending_draft_count, 3);

    const open = await api("GET", "/drafts");
    assert.deepEqual(open.json?.items?.map ? [...(open.json.items as unknown as Array<{ id: number }>)].map((d) => d.id) : null, [a, b, c], "oldest first");
    const first = (open.json.items as unknown as Array<Record<string, unknown>>)[0] ?? {};
    assert.equal(first.target_label, "Nguyễn Văn Đạt");
    assert.equal(first.reason, "agent: trả lời lời mời");
    assert.equal(first.newer_message_count, 0);
    assert.match(String(first.short_code), /^[ACDEFHJKMNPRTVWXY3479]{3}$/);
    const page = await api("GET", "/drafts?limit=2");
    assert.equal(page.json?.items?.length, 2);
    const rest = await api("GET", `/drafts?limit=2&cursor=${str(page.json?.next_cursor)}`);
    assert.equal(rest.json?.items?.[0]?.id, c);
    assert.equal(rest.json?.next_cursor, null);
    const detail = await api("GET", `/drafts/${a}`);
    assert.ok(Array.isArray(detail.json?.context_messages) && (detail.json.context_messages as unknown as unknown[]).length > 0);
    assert.equal((await api("GET", "/drafts/999")).status, 404);
    assert.equal((await api("GET", "/drafts/abc")).status, 404);
    assert.equal((await api("GET", "/drafts?view=nope")).status, 422);

    // a write from another site never reaches a draft
    const cross = await call(server.port, "POST", `/instances/default/drafts/${a}/send`, { body: { version: 1, text: "x" }, headers: { origin: "https://evil.example" } });
    assert.equal(cross.status, 403);
    assert.equal((await api("POST", `/drafts/${a}/send`, { text: "x" })).status, 422, "version is required");
    const conflict = await api("POST", `/drafts/${a}/send`, { version: 5, text: "x" });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json?.error?.code, "version_conflict");
    assert.equal(client.count("sendMessage"), 0);

    // edited and sent, with sending OFF and an empty allowlist: the owner's click is the approval
    const sent = await api("POST", `/drafts/${a}/send`, { version: 1, text: "Hẹn 8h nhé" });
    assert.equal(sent.status, 200, sent.body);
    assert.equal(sent.json?.status, "sent");
    assert.equal(sent.json?.draft?.status, "sent");
    assert.equal(sent.json?.draft?.text, "Hẹn 8h nhé");
    assert.equal(sent.json?.draft?.original_text, "Hẹn 7h nhé");
    assert.equal(sent.json?.draft?.decided_via, "owner_ui");
    assert.equal(client.count("sendMessage"), 1);
    withDb((db) => assert.deepEqual({ ...one<Record<string, unknown>>(db, "SELECT origin, draft_id, status FROM send_attempts WHERE id = ?", Number(sent.json?.send_attempt_id)) },
      { origin: "owner_ui", draft_id: a, status: "sent" }));
    assert.equal((await api("POST", `/drafts/${a}/send`, { version: 3, text: "lại" })).json?.error?.code, "version_conflict", "sent once");

    // a new message in the group after the draft: confirm before sending
    withDb((db) => new IngestPayloadUseCase(db, accountId).message(MessageMapper.fromZaloMessage(
      groupMsg("8000000000888", { uidFrom: FRIEND_A, content: "Mấy giờ về?", ts: String(Date.now() + 1_000) }), "listen", OWN_ID)));
    const groupDraft = await api("GET", `/drafts/${b}`);
    assert.equal(groupDraft.json?.newer_message_count, 1);
    const stale = await api("POST", `/drafts/${b}/send`, { version: 1, text: "Dạ con về ạ" });
    assert.equal(stale.status, 409);
    assert.equal(stale.json?.error?.code, "draft_stale");
    const anyway = await api("POST", `/drafts/${b}/send`, { version: 1, text: "Dạ con về ạ", confirm_stale: true });
    assert.equal(anyway.json?.status, "sent", anyway.body);

    // the owner's limit (2 per minute) holds for drafts too: refused, and the draft waits
    const limited = await api("POST", `/drafts/${c}/send`, { version: 1, text: "Thêm một nháp" });
    assert.equal(limited.status, 200);
    assert.equal(limited.json?.status, "refused");
    assert.match(str(limited.json?.reason), /2 lần\/phút/);
    assert.equal(limited.json?.draft?.status, "pending");
    assert.equal(client.count("sendMessage"), 2);

    const discarded = await api("POST", `/drafts/${c}/discard`, { version: Number(limited.json?.draft?.version), reason: "để mai" });
    assert.equal(discarded.status, 200, discarded.body);
    assert.equal(discarded.json?.status, "discarded");
    assert.equal(discarded.json?.discard_reason, "owner");
    assert.equal(discarded.json?.discard_note, "để mai");
    assert.equal((await api("POST", `/drafts/${c}/discard`, { version: Number(discarded.json?.version) })).status, 409);

    const closed = await api("GET", "/drafts?view=closed");
    assert.deepEqual((closed.json.items as unknown as Array<{ id: number }>).map((d) => d.id), [c, b, a], "newest first");
    assert.equal((await api("GET", "/drafts")).json?.items?.length, 0);
    assert.equal((await api("GET", "/status")).json?.pending_draft_count, 0);
  } finally {
    await server.close();
  }
});

test("Zalo cannot be logged in to: the send is refused before the draft is claimed, so it stays pending", async () => {
  const id = withDb((db) => new CreateDraftUseCase(db).execute({
    conversation: conversationOf(db, FRIEND_A), text: "Chờ đăng nhập", mentions: [], quote: null, inResponseTo: null, reason: null, clientLabel: null,
  }).id);
  const server = await start(() => Promise.reject(new Error("chưa có phiên")));
  try {
    const r = await call(server.port, "POST", `/instances/default/drafts/${id}/send`, { body: { version: 1, text: "Chờ đăng nhập" } });
    assert.equal(r.status, 409);
    assert.equal(r.json?.error?.code, "refused");
    assert.match(str(r.json?.error?.message), /chưa có phiên/);
  } finally {
    await server.close();
  }
  withDb((db) => {
    assert.equal(one<{ status: string; version: number }>(db, "SELECT status, version FROM drafts WHERE id = ?", id).status, "pending");
    assert.equal(count(db, "send_attempts", "draft_id = ?", id), 0);
  });
});
