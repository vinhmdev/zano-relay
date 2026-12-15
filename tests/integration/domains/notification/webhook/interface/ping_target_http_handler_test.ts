import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { UiModule, type UiServer } from "../../../../../../src/bootstrap/ui_module.ts";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { isolatedHome, writeConfig } from "../../../../../support/home_fixture.ts";
import { startWebhookServer, type WebhookServer } from "../../../../../support/webhook_server_fixture.ts";
import { FakeZaloClient } from "../../../../../support/zalo_client_fake.ts";

const { home } = isolatedHome();
const CONFIG_DIR = path.join(home, ".config", "zano-relay");
const TARGETS_FILE = path.join(CONFIG_DIR, "webhook_targets.json");
const DATA_DIR = path.join(home, ".local", "share", "zano-relay");
/** in every URL of this file; must never come back from the server, reach a log line or the database */
const SECRET = /S3CRET/;

interface Json { readonly [key: string]: Json }
interface Reply { status: number; body: string; json: Json }
interface Target { target_id: string; version: number; kind: string; label: string; url_masked: string; events: string[]; is_enabled: boolean; last_test: { is_ok: boolean; http_status: number | null; error: string | null } | null; pending_delivery_count: number }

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

const errorOf = (r: Reply): { code?: string; message?: string } => (r.json.error ?? {});

const logs: string[] = [];
async function start(): Promise<UiServer> {
  return UiModule.startServer({
    firstInstance: "default", startInstance: null, globals: {}, port: 0, log: LoggerAdapter.createLogger("debug", (l) => logs.push(l)), connect: async () => new FakeZaloClient(),
    launchdJobState: async () => ({ loaded: false, running: false, pid: null }), kickstart: async () => ({ code: 0 }),
    uiDir: path.join(home, "no-ui"), home,
    agentApps: { home, env: { PATH: "" }, nodePath: "/usr/local/bin/node", binDirs: [], applicationDirs: [], listOrcaBots: () => Promise.resolve([]) },
  });
}

/** A page on a config whose notify.webhook_url is `configUrl`, with every answer kept for the secret check. */
async function page(configUrl: string): Promise<{ api: (method: string, p: string, body?: unknown) => Promise<Reply>; target: (r: Reply) => Target; list: () => Promise<Target[]>; close: () => Promise<void> }> {
  fs.rmSync(TARGETS_FILE, { force: true });
  writeConfig(path.join(CONFIG_DIR, "config.yaml"), `notify:\n  webhook_url: "${configUrl}"\n`);
  const server = await start();
  const bodies: string[] = [];
  const api = async (method: string, p: string, body?: unknown): Promise<Reply> => {
    const r = await call(server.port, method, `/instances/default${p}`, method === "GET" || method === "DELETE" ? {} : { body: body ?? {} });
    bodies.push(r.body);
    return r;
  };
  return {
    api, target: (r) => r.json as unknown as Target, list: async () => (await api("GET", "/ping-targets")).json.items as unknown as Target[],
    close: async () => {
      await server.close();
      assert.doesNotMatch(bodies.join("\n"), SECRET, "an answer holds a URL");
      assert.doesNotMatch(logs.join("\n"), SECRET, "a log line holds a URL");
      for (const f of fs.readdirSync(DATA_DIR).filter((name) => name.startsWith("zano-relay.db"))) assert.doesNotMatch(fs.readFileSync(path.join(DATA_DIR, f), "latin1"), SECRET, `${f} holds a URL`);
    },
  };
}

test("Báo tin: the config.yaml webhook is shown until the first change stores it; add, edit, off, delete by version; URLs only go in", async () => {
  const p = await page("https://hooks.example.com/whk_S3CRETconfig-abcd");
  try {
    const first = await p.api("GET", "/ping-targets");
    assert.equal(first.status, 200, first.body);
    assert.equal(Boolean(first.json.is_import_pending), true);
    assert.deepEqual((await p.list()).map((t) => [t.target_id, t.url_masked, t.is_enabled]), [["config", "https://hooks.example.com/…abcd", true]]);
    assert.equal(fs.existsSync(TARGETS_FILE), false, "looking writes nothing");

    const added = await p.api("POST", "/ping-targets", { kind: "orca", label: " Bot trực ", url: " https://orca.example.com/hooks/whk_S3CRETorca-1234 " });
    assert.equal(added.status, 201, added.body);
    const orca = p.target(added);
    assert.deepEqual([orca.kind, orca.label, orca.url_masked, orca.events, orca.is_enabled, orca.version, orca.last_test], ["orca", "Bot trực", "https://orca.example.com/…1234", ["zalo.messages", "zalo.session_lost"], true, 1, null]);
    assert.equal(fs.statSync(TARGETS_FILE).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(CONFIG_DIR).sort(), ["config.yaml", "webhook_targets.json"], "no temp file and no backup copy of the secrets");
    const after = await p.api("GET", "/ping-targets");
    assert.equal(Boolean(after.json.is_import_pending), false);
    assert.deepEqual((await p.list()).map((t) => t.target_id), ["config", orca.target_id]);

    const edited = p.target(await p.api("PUT", `/ping-targets/${orca.target_id}`, { version: 1, label: "Bot đêm", events: ["zalo.session_lost"], url: "https://orca.example.com/hooks/whk_S3CRETnew-5678" }));
    assert.deepEqual([edited.label, edited.events, edited.url_masked, edited.version], ["Bot đêm", ["zalo.session_lost"], "https://orca.example.com/…5678", 2]);
    const stale = await p.api("PUT", `/ping-targets/${orca.target_id}`, { version: 1, is_enabled: false });
    assert.deepEqual([stale.status, errorOf(stale).code], [409, "version_conflict"]);
    assert.equal(p.target(await p.api("PUT", "/ping-targets/config", { version: 1, kind: "n8n", is_enabled: false })).is_enabled, false);
    const status = await p.api("GET", "/status");
    assert.deepEqual([status.json.webhook?.target_count, status.json.webhook?.url_masked] as unknown[], [1, "https://orca.example.com/…5678"]);

    assert.equal((await p.api("DELETE", `/ping-targets/${orca.target_id}?version=1`)).status, 409);
    assert.equal((await p.api("DELETE", `/ping-targets/${orca.target_id}`)).status, 422, "version is required");
    assert.equal((await p.api("DELETE", `/ping-targets/${orca.target_id}?version=2`)).status, 204);
    assert.equal((await p.api("DELETE", `/ping-targets/${orca.target_id}?version=2`)).status, 404);
    assert.equal((await p.api("PUT", `/ping-targets/${orca.target_id}`, { version: 2, label: "x" })).status, 404);

    const good = { kind: "custom", label: "x", url: "https://a.example/S3CRET" };
    for (const [body, why] of [
      [{ ...good, url: "http://a.example/S3CRET" }, "plain http to another machine"], [{ ...good, url: "S3CRET" }, "not a URL"], [{ ...good, url: "file:///S3CRET" }, "not http"],
      [{ ...good, url: "https://user:S3CRET@a.example/x" }, "credentials in the URL"], [{ ...good, url: `https://a.example/S3CRET${"x".repeat(2048)}` }, "too long"],
      [{ ...good, label: "  " }, "no name"], [{ ...good, events: [] }, "no event"], [{ ...good, events: ["zalo.drafts_pending"] }, "unknown event"], [{ ...good, kind: "slack" }, "unknown kind"], [{ ...good, path: "/tmp/x" }, "unknown field"],
    ] as const) assert.equal((await p.api("POST", "/ping-targets", body)).status, 422, why);

    for (let i = (await p.list()).length; i < 20; i++) assert.equal((await p.api("POST", "/ping-targets", { ...good, label: `n${i}` })).status, 201);
    const full = await p.api("POST", "/ping-targets", good);
    assert.equal(full.status, 422);
    assert.match(errorOf(full).message ?? "", /tối đa 20 nơi nhận/);

    // broken by hand: said on the page, nothing overwritten
    fs.writeFileSync(TARGETS_FILE, '{"targets": [{"url": "https://a.example/S3CRET"', { mode: 0o600 });
    const broken = await p.api("GET", "/ping-targets");
    assert.deepEqual([broken.status, errorOf(broken).code], [409, "unparseable_file"]);
    assert.equal((await p.api("POST", "/ping-targets", good)).status, 409);
    assert.equal((await p.api("GET", "/status")).status, 200, "the overview still opens");
  } finally {
    await p.close();
  }
});

test("Gửi thử: one zalo.test event at once, outside the outbox, also for a target that is off; the result is kept without changing the version", async () => {
  const receiver: WebhookServer = await startWebhookServer();
  const p = await page(receiver.url);
  try {
    const off = p.target(await p.api("PUT", "/ping-targets/config", { version: 1, is_enabled: false }));
    const ok = await p.api("POST", "/ping-targets/config/test");
    assert.equal(ok.status, 200, ok.body);
    assert.deepEqual([ok.json.is_ok, ok.json.http_status, ok.json.error] as unknown[], [true, 200, null]);
    assert.equal(receiver.received.length, 1);
    const sent = receiver.received[0];
    assert.deepEqual([sent?.body.event, sent?.body.is_test, sent?.body.instance, sent?.body.account_zalo_uid], ["zalo.test", true, "default", null]);
    assert.match(String(sent?.body.delivery_id), /^zalo\.test:config:\d+$/);
    assert.equal(sent?.headers["x-zano-relay-event"], "zalo.test");

    receiver.replies.push({ status: 500 });
    const failed = await p.api("POST", "/ping-targets/config/test");
    assert.deepEqual([failed.status, failed.json.is_ok, failed.json.http_status, failed.json.error] as unknown[], [200, false, 500, "bên nhận trả HTTP 500"]);
    const [now] = await p.list();
    assert.deepEqual([now?.version, now?.last_test?.is_ok, now?.pending_delivery_count], [off.version, false, 0]);

    await receiver.close();
    const down = await p.api("POST", "/ping-targets/config/test");
    assert.deepEqual([down.json.is_ok, down.json.http_status] as unknown[], [false, null]);
    assert.match(down.json.error as unknown as string, /ECONNREFUSED|fetch failed/);
    assert.equal((await p.api("POST", "/ping-targets/nope/test")).status, 404);
  } finally {
    await p.close();
  }
});
