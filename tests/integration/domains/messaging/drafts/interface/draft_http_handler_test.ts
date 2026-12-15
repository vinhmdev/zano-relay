import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { UiModule, type UiServer } from "../../../../../../src/bootstrap/ui_module.ts";
import { DatabaseAdapter, type Db } from "../../../../../../src/core/database/database_adapter.ts";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { MigrationAdapter } from "../../../../../../src/core/database/migration_adapter.ts";
import { CreateDraftUseCase } from "../../../../../../src/domains/messaging/drafts/usecases/create_draft_usecase.ts";
import { CloudThreadRepository } from "../../../../../../src/domains/messaging/outbound/index.ts";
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
    const base = { mentions: [], quote: null, inResponseTo: null, clientLabel: "test-agent" };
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
    assert.equal(first.reason, null, "a send_message turned draft carries no reason");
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
    conversation: conversationOf(db, FRIEND_A), text: "Chờ đăng nhập", mentions: [], quote: null, inResponseTo: null, clientLabel: null,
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

test("Duyệt nháp trong Cloud: off by default; the page turns it on and off in config.yaml (other keys kept), turning it on shows the line that links Cloud; a cross-site write is refused", async () => {
  const configFile = path.join(home, ".config", "zano-relay", "config.yaml");
  const server = await start(async () => new FakeZaloClient());
  const api = (method: string, body?: unknown, headers?: Record<string, string>) =>
    call(server.port, method, "/instances/default/cloud-review", method === "GET" ? {} : { body: body ?? {}, ...(headers ? { headers } : {}) });
  try {
    const before = await api("GET");
    assert.equal(before.status, 200);
    assert.deepEqual({ ...before.json }, {
      is_dry_run: false, config_file: configFile, is_enabled: false, config_problem: null, link: { state: "none", line: null, linked_at: null, thread_name: null },
    });
    const on = await api("PUT", { is_enabled: true });
    assert.equal(on.status, 200, on.body);
    assert.equal(on.json?.is_enabled, true);
    // "Cloud của tôi" is not linked yet: a code is open, and the page shows the line to type there (never a thread id)
    const link = on.json?.link as unknown as { state: string; line: string | null; linked_at: number | null };
    assert.equal(link.state, "waiting");
    assert.match(link.line ?? "", /^Zano [0-9A-Z]{4}$/);
    assert.deepEqual((await api("GET")).json?.link, link, "the same code until it is typed");
    // the line typed in a 1-1 thread with nobody else in it: "confirming" until the owner says it is "Cloud của tôi"
    // (a thread with no stored name has no name, never its id); confirming is a guarded write
    const confirm = (linkedAt: number, headers?: Record<string, string>) =>
      call(server.port, "POST", "/instances/default/cloud-review/link/confirm", { body: { linked_at: linkedAt }, ...(headers ? { headers } : {}) });
    assert.equal((await confirm(1)).status, 409, "nothing linked yet");
    withDb((db) => {
      const accountId = one<{ id: number }>(db, "SELECT id FROM accounts").id;
      new CloudThreadRepository(db).link(accountId, "9001000000000000777", null, Date.now());
    });
    const confirming = (await api("GET")).json?.link as unknown as { state: string; thread_name: string | null; linked_at: number };
    assert.deepEqual([confirming.state, confirming.thread_name], ["confirming", null]);
    assert.equal((await confirm(confirming.linked_at, { origin: "http://evil.example" })).status, 403);
    assert.equal((await confirm(confirming.linked_at - 1)).status, 409, "a stale tab's link time is refused");
    assert.equal((await call(server.port, "POST", "/instances/default/cloud-review/link/confirm", { body: {} })).status, 422);
    const confirmed = await confirm(confirming.linked_at);
    assert.equal(confirmed.status, 200, confirmed.body);
    assert.equal((confirmed.json?.link as unknown as { state: string }).state, "linked");
    assert.equal(withDb((db) => count(db, "cloud_threads", "confirmed_at IS NOT NULL")), 1);
    // linked to a chat where someone else wrote (here FRIEND_A's, as if typed there by mistake): named, and "foreign"
    withDb((db) => {
      const accountId = one<{ id: number }>(db, "SELECT id FROM accounts").id;
      new CloudThreadRepository(db).link(accountId, FRIEND_A, null, Date.now());
    });
    const linked = (await api("GET")).json?.link as unknown as { state: string; line: string | null; thread_name: string | null; linked_at: number };
    assert.deepEqual([linked.state, linked.line, linked.thread_name], ["foreign", null, "Nguyễn Văn Đạt"]);
    assert.equal((await confirm(linked.linked_at)).status, 409, "a thread where someone else wrote cannot be confirmed");
    assert.equal(withDb((db) => count(db, "cloud_threads", "confirmed_at IS NOT NULL")), 0, "a new link starts unconfirmed");
    // Bỏ nối: cross-site refused; then the link is gone and, the switch being on, a new code is open
    const unlink = (headers?: Record<string, string>) => call(server.port, "DELETE", "/instances/default/cloud-review/link", { body: {}, ...(headers ? { headers } : {}) });
    assert.equal((await unlink({ origin: "http://evil.example" })).status, 403);
    assert.equal(withDb((db) => count(db, "cloud_threads")), 1);
    const unlinked = await unlink();
    assert.equal(unlinked.status, 200, unlinked.body);
    const fresh = unlinked.json?.link as unknown as { state: string; line: string | null };
    assert.equal(fresh.state, "waiting");
    assert.match(fresh.line ?? "", /^Zano [0-9A-Z]{4}$/);
    assert.equal(withDb((db) => count(db, "cloud_threads")), 0);
    const text = fs.readFileSync(configFile, "utf8");
    assert.match(text, /cloud_review:\n {2}enabled: true/);
    assert.match(text, /per_minute: 2/, "the owner's other values are kept");
    assert.equal((await api("GET")).json?.is_enabled, true);
    assert.equal((await api("PUT", { is_enabled: "yes" })).status, 422);
    assert.equal((await api("PUT", { is_enabled: false, extra: 1 })).status, 422);
    assert.equal((await api("PUT", { is_enabled: false }, { origin: "http://evil.example" })).status, 403);
    assert.equal((await api("GET")).json?.is_enabled, true);
    assert.equal((await api("PUT", { is_enabled: false })).json?.is_enabled, false);
  } finally {
    await server.close();
  }
});

test("Duyệt nháp trong Cloud: omitted send.dry_run defaults to true, linking/confirming work via HTTP, and GET /cloud-review reads send.dry_run live from config.yaml", async () => {
  const configFile = path.join(home, ".config", "zano-relay", "config.yaml");
  const prior = fs.readFileSync(configFile, "utf8");
  writeConfig(configFile, ["send:", "  enabled: true"].join("\n"));
  const server = await start(async () => new FakeZaloClient());
  const api = (method: string, p = "", body?: unknown) =>
    call(server.port, method, `/instances/default/cloud-review${p}`, method === "GET" ? {} : { body: body ?? {} });
  try {
    const before = await api("GET");
    assert.equal(before.status, 200);
    assert.equal(before.json?.is_dry_run, true);
    assert.equal(before.json?.is_enabled, false);

    const on = await api("PUT", "", { is_enabled: true });
    assert.equal(on.status, 200);
    assert.equal(on.json?.is_dry_run, true);
    assert.equal(on.json?.is_enabled, true);
    const link = on.json?.link as unknown as { state: string; line: string | null };
    assert.equal(link.state, "waiting");

    withDb((db) => {
      const accountId = one<{ id: number }>(db, "SELECT id FROM accounts").id;
      new CloudThreadRepository(db).link(accountId, "5148847111420578330", null, Date.now());
    });
    const confirming = await api("GET");
    const confirmingLink = confirming.json?.link as unknown as { state: string; linked_at: number };
    assert.equal(confirmingLink.state, "confirming");

    const confirmed = await api("POST", "/link/confirm", { linked_at: confirmingLink.linked_at });
    assert.equal(confirmed.status, 200);
    assert.equal((confirmed.json?.link as unknown as { state: string }).state, "linked");

    // editing config.yaml to dry_run: false is reflected immediately by GET /cloud-review without restarting web
    writeConfig(configFile, ["cloud_review:", "  enabled: true", "send:", "  enabled: true", "  dry_run: false"].join("\n"));
    const liveFalse = await api("GET");
    assert.equal(liveFalse.json?.is_dry_run, false);
  } finally {
    await server.close();
    fs.writeFileSync(configFile, prior, { mode: 0o600 });
  }
});
