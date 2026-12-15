import { spawn } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { CliModule } from "../../../src/bootstrap/cli_module.ts";
import { AGENT_APP_IDS } from "../../../src/domains/integration/agent_apps/models/agent_app_model.ts";
import { UiModule, type UiServer } from "../../../src/bootstrap/ui_module.ts";
import { DatabaseAdapter } from "../../../src/core/database/database_adapter.ts";
import { LoggerAdapter } from "../../../src/core/logging/logger_adapter.ts";
import { LaunchdAdapter, type LaunchdJobState } from "../../../src/core/process/launchd_adapter.ts";
import type { AddressInfo } from "node:net";
import type { CliDeps } from "../../../src/shared/cli/cli_context_adapter.ts";
import type { QrLoginDriver } from "../../../src/domains/identity/session/index.ts";
import { SessionFileRepository } from "../../../src/domains/identity/session/adapters/session_file_repository.ts";
import { SessionCheckRepository } from "../../../src/domains/identity/session/adapters/session_check_repository.ts";
import { SaveAccountUseCase } from "../../../src/domains/identity/account/index.ts";
import { ListenerLeaseRepository } from "../../../src/domains/sync/listener_leases/index.ts";
import { SyncRunRepository } from "../../../src/domains/sync/sync_runs/index.ts";
import { one } from "../../support/database_fixture.ts";
import { isolatedHome, writeConfig } from "../../support/home_fixture.ts";
import { launchdJob, OWNER_HOME } from "../../support/launchd_fixture.ts";
import { FakeZaloClient } from "../../support/zalo_client_fake.ts";

const { home } = isolatedHome();
const DATA_DIR = path.join(home, ".local", "share", "zano-relay");
const CONFIG = path.join(home, ".config", "zano-relay", "config.yaml");
const HTTP_TOKEN = "zr_" + "a".repeat(36) + "9f2c";
const WEBHOOK = "https://hooks.example.com/hooks/automation/whk_S3CRETtoken0123456789abcd";
const LABEL = "local.zano-relay.daemon";
writeConfig(CONFIG, ["http:", `  token: "${HTTP_TOKEN}"`, "notify:", `  webhook_url: "${WEBHOOK}"`].join("\n"));

const uiDir = path.join(home, "ui-dist");
fs.mkdirSync(path.join(uiDir, "assets"), { recursive: true });
fs.writeFileSync(path.join(uiDir, "index.html"), "<!doctype html><title>Zano-relay</title><script type=module src=/assets/app.js></script>");
fs.writeFileSync(path.join(uiDir, "assets", "app.js"), "console.log('ui')");

const PNG = Buffer.from("89504e470d0a1a0a", "hex");

/** A QR login that shows one QR, then waits for the test to "scan" it (or for the abort). */
function qrDriver() {
  let scan: (() => void) | null = null;
  const scanned = new Promise<void>((r) => { scan = r; });
  const driver: QrLoginDriver = async (hooks) => {
    await hooks.onQr(PNG);
    await new Promise<void>((resolve, reject) => {
      void scanned.then(resolve);
      hooks.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
    hooks.onScanned("Chủ tài khoản");
    hooks.onCredentials({ imei: "imei-new", userAgent: "UA", cookie: [] });
    return new FakeZaloClient();
  };
  return { driver, scan: () => scan?.() };
}

/** A parsed JSON reply, walked without casts: every key is another Json (missing ones read as undefined at runtime). */
interface Json { readonly [key: string]: Json }
interface Reply { status: number; headers: http.IncomingHttpHeaders; body: string; json: Json }
const str = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v) ?? "");

/** Plain node:http (fetch adds Sec-Fetch-Mode and refuses a custom Host). */
/** A request as the page sends it (writes: same Origin, `Sec-Fetch-Site: same-origin`, JSON); a header set to undefined is left out. */
function call(port: number, method: string, p: string, o: { headers?: Record<string, string | undefined>; body?: unknown; raw?: string } = {}): Promise<Reply> {
  const payload = o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body));
  const headers = Object.fromEntries(Object.entries({
    host: `127.0.0.1:${port}`,
    ...(payload !== undefined ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) } : {}),
    ...(method !== "GET" ? { origin: `http://127.0.0.1:${port}`, "sec-fetch-site": "same-origin" } : {}),
    ...o.headers,
  }).filter((e): e is [string, string] => e[1] !== undefined));
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        let json = {} as Json;
        try { json = JSON.parse(body) as Json; } catch { /* not JSON */ }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body, json });
      });
    });
    req.on("error", reject);
    req.end(payload);
  });
}

/** Any free port, released at once (for a test that starts the real `web` command on a fixed port). */
async function freePort(): Promise<number> {
  const probe = http.createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", () => r()));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((r) => probe.close(() => r()));
  return port;
}

async function start(over: { launchd?: LaunchdJobState | null; kick?: number; driver?: QrLoginDriver; startInstance?: string | null; connectGate?: Promise<void> } = {}) {
  const kicks: string[] = [];
  const client = new FakeZaloClient();
  const server: UiServer = await UiModule.startServer({
    firstInstance: "default", startInstance: over.startInstance ?? null, globals: {}, port: 0, log: LoggerAdapter.silentLogger,
    // connectGate: logging in with the saved session takes until the test lets it finish
    connect: async () => { await over.connectGate; return client; },
    // a fake launchctl: never the machine's real launchd
    launchdJobState: async () => (over.launchd === undefined ? { loaded: false, running: false, pid: null } : over.launchd),
    kickstart: async (label) => { kicks.push(label); return { code: over.kick ?? 0 }; },
    ...(over.driver ? { loginDriver: over.driver } : {}),
    uiDir, home, userHome: OWNER_HOME,
    agentApps: { home, env: { PATH: "" }, nodePath: "/usr/local/bin/node", binDirs: [], applicationDirs: [], listOrcaBots: () => Promise.resolve(["Bot Manager"]) },
  });
  // what the page sends: same origin, JSON on every write
  const api = async (method: string, p: string, body?: unknown) =>
    call(server.port, method, `/api/v1${p}`, method === "GET" ? {} : { body: body ?? {} });
  return { server, kicks, client, api };
}

/** The job of this test's default instance (its plist sets HOME to the test's temp HOME). */
const ownJob = (o: { running?: boolean; pid?: number } = {}): LaunchdJobState => launchdJob({ ...o, home });

test("plain URL, no ticket and no token: the page and every GET work as they are; start_instance says which instance to open", async () => {
  const s = await start({ startInstance: "default" });
  try {
    assert.equal(s.server.url, `http://127.0.0.1:${s.server.port}/`);
    assert.doesNotMatch(s.server.url, /#|ticket|instance=/);
    const list = await s.api("GET", "/instances");
    assert.equal(list.status, 200);
    assert.equal(list.json?.instances?.[0]?.name, "default");
    assert.equal(list.json?.instances?.[0]?.is_openable, true);
    assert.equal(list.json?.start_instance, "default");
    assert.equal(list.headers["cache-control"], "no-store");
    assert.equal(list.headers["set-cookie"], undefined, "no cookies");
    assert.equal(list.headers["access-control-allow-origin"], undefined, "no CORS");
    assert.equal((await s.api("POST", "/session", { ticket: "x" })).status, 404, "POST /session is gone");
    assert.equal((await call(s.server.port, "POST", "/control/v1/links", { body: {} })).status, 405, "the control route is gone (a plain path)");
    // a typed address (Sec-Fetch-Site: none) may GET; another site may not
    assert.equal((await call(s.server.port, "GET", "/api/v1/instances", { headers: { "sec-fetch-site": "none" } })).status, 200);
    for (const site of ["cross-site", "same-site"]) {
      const r = await call(s.server.port, "GET", "/api/v1/instances", { headers: { "sec-fetch-site": site } });
      assert.equal(r.status, 403, site);
      assert.equal(r.json?.error?.code, "forbidden_origin");
    }
  } finally {
    await s.server.close();
  }
  const none = await start();
  try {
    assert.equal((await none.api("GET", "/instances")).json?.start_instance, null, "no NAME=: the page picks (remembered, default, first)");
  } finally {
    await none.server.close();
  }
});

test("every state-changing POST (login, restart, shutdown, sync, phone sync) refuses a cross-site or foreign-Host request, and nothing runs", async () => {
  SessionFileRepository.saveSession(path.join(DATA_DIR, "session.json"), { imei: "imei-old", userAgent: "UA", cookie: [] });
  const qr = qrDriver();
  const s = await start({ driver: qr.driver, launchd: ownJob() });
  try {
    const port = s.server.port;
    const json = { "content-type": "application/json" };
    const writes: Array<[string, unknown]> = [
      ["/instances/default/login", { force: true }], ["/instances/default/daemon/restart", {}], ["/shutdown", {}],
      ["/instances/default/sync-runs", { scope: "contacts" }], ["/instances/default/phone-sync-requests", {}],
    ];
    const bad: Array<[string, Record<string, string | undefined>, number, string]> = [
      ["another site", { origin: "https://evil.example" }, 403, "forbidden_origin"],
      ["another local port", { origin: `http://127.0.0.1:${port + 1}` }, 403, "forbidden_origin"],
      ["localhost vs 127.0.0.1", { origin: `http://localhost:${port}` }, 403, "forbidden_origin"],
      ["no Origin", { origin: "" }, 403, "forbidden_origin"],
      ["Origin null", { origin: "null" }, 403, "forbidden_origin"],
      ["Sec-Fetch-Site cross-site", { "sec-fetch-site": "cross-site" }, 403, "forbidden_origin"],
      ["Sec-Fetch-Site same-site", { "sec-fetch-site": "same-site" }, 403, "forbidden_origin"],
      ["a typed address", { "sec-fetch-site": "none" }, 403, "forbidden_origin"],
      ["missing Sec-Fetch-Site (right Origin)", { "sec-fetch-site": undefined }, 403, "forbidden_origin"],
      ["foreign Host (DNS rebinding)", { host: `evil.example:${port}`, origin: `http://evil.example:${port}` }, 403, "forbidden_host"],
      ["another port in Host", { host: `127.0.0.1:${port + 1}`, origin: `http://127.0.0.1:${port + 1}` }, 403, "forbidden_host"],
      ["a form post (text/plain)", { "content-type": "text/plain" }, 415, "unsupported_media_type"],
      ["a form post (urlencoded)", { "content-type": "application/x-www-form-urlencoded" }, 415, "unsupported_media_type"],
    ];
    for (const [p, body] of writes) {
      for (const [why, headers, status, code] of bad) {
        const r = await call(port, "POST", `/api/v1${p}`, { raw: JSON.stringify(body), headers: { ...json, ...headers } });
        assert.equal(r.status, status, `${p}: ${why}: ${r.body}`);
        assert.equal(r.json?.error?.code, code, `${p}: ${why}`);
      }
      // without any body, a write still needs the JSON type (a cross-site fetch then needs a preflight, never answered)
      const empty = await call(port, "POST", `/api/v1${p}`, { headers: { "content-type": "" } });
      assert.equal(empty.status, 415, `${p}: no body, no type`);
    }
    assert.deepEqual(s.kicks, [], "no kickstart");
    assert.equal(fs.existsSync(path.join(DATA_DIR, "login.lock")), false, "no login started");
    assert.equal(s.client.calls.length, 0, "no sync ran: no Zalo call at all");
    let stopped = false;
    void s.server.shutdownRequested.then(() => { stopped = true; });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(stopped, false, "no shutdown");
    assert.equal((await s.api("GET", "/instances")).status, 200, "still serving");

    const big = await call(port, "POST", "/api/v1/instances/default/sync-runs", { raw: JSON.stringify({ scope: "x".repeat(70 * 1024) }) });
    assert.equal(big.status, 413);
    assert.equal(big.json?.error?.code, "payload_too_large");
    assert.equal((await call(port, "POST", "/api/v1/instances/default/sync-runs", { raw: "{nope" })).status, 422);
    assert.equal((await call(port, "GET", "/api/v1/instances", { headers: { host: `evil.example:${port}` } })).json?.error?.code, "forbidden_host");
  } finally {
    await s.server.close();
    fs.rmSync(path.join(DATA_DIR, "session.json"), { force: true });
  }
});

test("send switch (ADR-0010): GET shows send.enabled as the file says now; PUT writes it in place (comments, token, 0600 kept); bad bodies are 422; a broken file is 409", async () => {
  const original = fs.readFileSync(CONFIG, "utf8");
  // a comment the owner wrote must survive the edit
  fs.writeFileSync(CONFIG, `# cấu hình của tôi\n${original}\nsend:\n  # tắt cho chắc\n  enabled: false\n  dry_run: false\n  allowlist: ["7001000000000000101"]\n`);
  const s = await start();
  try {
    const before = await s.api("GET", "/instances/default/send-settings");
    assert.equal(before.status, 200, before.body);
    assert.equal(before.json?.is_send_enabled, false);
    assert.equal(before.json?.allowlist_count, 1);
    assert.equal(before.json?.config?.config_file, CONFIG);
    assert.equal(before.json?.config_problem, null);
    assert.equal(before.json?.cli_command, "npx github:vinhmdev/zano-relay config send on|off");
    assert.equal((await s.api("GET", "/instances/default/status")).json?.send?.is_send_enabled, false);

    const on = await s.api("PUT", "/instances/default/send-settings", { is_send_enabled: true });
    assert.equal(on.status, 200, on.body);
    assert.equal(on.json?.is_send_enabled, true);
    const text = fs.readFileSync(CONFIG, "utf8");
    assert.match(text, /^# cấu hình của tôi$/m);
    assert.match(text, /# tắt cho chắc\n {2}enabled: true\n/);
    assert.ok(text.includes(HTTP_TOKEN) && text.includes(WEBHOOK), "every other value is kept");
    assert.equal(fs.statSync(CONFIG).mode & 0o777, 0o600);
    // the status (Tổng quan) reads the file again, not what `web` loaded at its start
    assert.equal((await s.api("GET", "/instances/default/status")).json?.send?.is_send_enabled, true);
    // the same value again leaves the file alone
    const mtime = fs.statSync(CONFIG).mtimeMs;
    assert.equal((await s.api("PUT", "/instances/default/send-settings", { is_send_enabled: true, version: 0 })).status, 200);
    assert.equal(fs.statSync(CONFIG).mtimeMs, mtime);

    for (const body of [{}, { is_send_enabled: "yes" }, { is_send_enabled: true, default_user_mode: "draft_only" }, { default_group_mode: "sometimes", version: 0 }, { is_mcp_send_enabled: true }]) {
      const r = await s.api("PUT", "/instances/default/send-settings", body);
      assert.equal(r.status, 422, JSON.stringify(body));
      assert.equal(r.json?.error?.code, "invalid_request");
    }
    assert.match(fs.readFileSync(CONFIG, "utf8"), /enabled: true/, "a refused body changes nothing");

    const off = await s.api("PUT", "/instances/default/send-settings", { is_send_enabled: false });
    assert.equal(off.json?.is_send_enabled, false);
    assert.match(fs.readFileSync(CONFIG, "utf8"), /# tắt cho chắc\n {2}enabled: false\n/);

    // readable by others: never rewritten; GET says why and reads as off
    fs.chmodSync(CONFIG, 0o644);
    const refused = await s.api("PUT", "/instances/default/send-settings", { is_send_enabled: true });
    assert.equal(refused.status, 409, refused.body);
    assert.equal(refused.json?.error?.code, "refused");
    assert.match(str(refused.json?.error?.message), /chmod 600/);
    const broken = await s.api("GET", "/instances/default/send-settings");
    assert.equal(broken.json?.is_send_enabled, false);
    assert.match(str(broken.json?.config_problem), /chmod 600/);
    assert.match(fs.readFileSync(CONFIG, "utf8"), /enabled: false/);

    // a file this process may not read at all (EACCES): the overview still loads and names it; the PUT is refused, not a 500
    fs.chmodSync(CONFIG, 0o000);
    const status = await s.api("GET", "/instances/default/status");
    assert.equal(status.status, 200, status.body);
    assert.equal(status.json?.send?.is_send_enabled, false);
    assert.match(str(status.json?.send?.config_problem), /EACCES/);
    const unreadable = await s.api("PUT", "/instances/default/send-settings", { is_send_enabled: true });
    assert.equal(unreadable.status, 409, unreadable.body);
  } finally {
    await s.server.close();
    fs.chmodSync(CONFIG, 0o600);
    fs.writeFileSync(CONFIG, original);
  }
});

test("send switch: PUT /send-settings refuses a cross-site, foreign-Host or non-JSON request, and the file is not touched", async () => {
  const original = fs.readFileSync(CONFIG, "utf8");
  const s = await start();
  try {
    const port = s.server.port;
    const body = JSON.stringify({ is_send_enabled: true });
    const bad: Array<[string, Record<string, string | undefined>, number, string]> = [
      ["another site", { origin: "https://evil.example" }, 403, "forbidden_origin"],
      ["another local port", { origin: `http://127.0.0.1:${port + 1}` }, 403, "forbidden_origin"],
      ["no Origin", { origin: "" }, 403, "forbidden_origin"],
      ["Origin null", { origin: "null" }, 403, "forbidden_origin"],
      ["Sec-Fetch-Site cross-site", { "sec-fetch-site": "cross-site" }, 403, "forbidden_origin"],
      ["Sec-Fetch-Site same-site", { "sec-fetch-site": "same-site" }, 403, "forbidden_origin"],
      ["missing Sec-Fetch-Site (right Origin)", { "sec-fetch-site": undefined }, 403, "forbidden_origin"],
      ["foreign Host (DNS rebinding)", { host: `evil.example:${port}`, origin: `http://evil.example:${port}` }, 403, "forbidden_host"],
      ["a form post (text/plain)", { "content-type": "text/plain" }, 415, "unsupported_media_type"],
      ["a form post (urlencoded)", { "content-type": "application/x-www-form-urlencoded" }, 415, "unsupported_media_type"],
    ];
    for (const [why, headers, status, code] of bad) {
      const r = await call(port, "PUT", "/api/v1/instances/default/send-settings", { raw: body, headers: { "content-type": "application/json", ...headers } });
      assert.equal(r.status, status, `${why}: ${r.body}`);
      assert.equal(r.json?.error?.code, code, why);
    }
    assert.equal(fs.readFileSync(CONFIG, "utf8"), original, "the file is byte for byte the same");
    assert.equal((await s.api("GET", "/instances/default/send-settings")).json?.is_send_enabled, false);
  } finally {
    await s.server.close();
  }
});

test("static files: the built page with CSP and security headers; traversal and unknown paths are 404", async () => {
  const s = await start();
  try {
    const page = await call(s.server.port, "GET", "/");
    assert.equal(page.status, 200);
    assert.match(page.body, /Zano-relay/);
    assert.match(String(page.headers["content-security-policy"]), /default-src 'self'.*frame-ancestors 'none'/);
    assert.match(String(page.headers["content-security-policy"]), /img-src 'self' data:;/, "the QR is shown from a data: URL; blob: is not needed");
    assert.equal(page.headers["x-content-type-options"], "nosniff");
    assert.equal(page.headers["referrer-policy"], "no-referrer");
    assert.equal(page.headers["cross-origin-resource-policy"], "same-origin", "no embedding the QR in another page");
    assert.equal((await call(s.server.port, "GET", "/assets/app.js")).headers["content-type"], "text/javascript; charset=utf-8");
    assert.equal((await call(s.server.port, "GET", "/../config.yaml")).status, 404);
    assert.equal((await call(s.server.port, "GET", "/api/v2/instances")).status, 404);
    assert.equal((await call(s.server.port, "POST", "/", { body: {} })).status, 405);
  } finally {
    await s.server.close();
  }
});

test("Tắt trang: POST /shutdown answers, then `web` closes and exits 0; the same port serves the next start; a busy port is an error, never another port", async () => {
  const port = await freePort();
  const out: string[] = [];
  const exits: number[] = [];
  const opened: string[] = [];
  const launchctl: string[] = [];
  const deps: CliDeps = {
    connect: async () => new FakeZaloClient(), loginQr: async () => new FakeZaloClient(), out: (t) => out.push(t),
    onSignal: () => () => {}, exit: (code) => { exits.push(code); },
    openUrl: async (url) => { opened.push(url); return true; },
    launchdJobState: async (label) => { launchctl.push(`print ${label}`); return null; },
    launchdKickstart: async (label) => { launchctl.push(`kickstart ${label}`); return null; },
  };
  const runWeb = (...args: string[]) => CliModule.buildProgram(deps).exitOverride().parseAsync(["node", "zano-relay", "web", "--port", String(port), ...args]);
  const waitServing = async (): Promise<void> => {
    for (let i = 0; i < 200; i++) {
      try {
        if ((await call(port, "GET", "/api/v1/instances")).status === 200) return;
      } catch { /* not listening yet */ }
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail("web did not start");
  };
  for (const round of [1, 2]) {
    const running = runWeb();
    await waitServing();
    assert.match(out.join("\n"), new RegExp(`^  http://127\\.0\\.0\\.1:${port}/$`, "m"), "the plain URL, no #ticket or #instance");
    assert.equal(opened.at(-1), `http://127.0.0.1:${port}/`);
    if (round === 1) {
      // a second `web` on the same port while this one runs: a clear Vietnamese error (exit 78), not a random port
      await assert.rejects(runWeb("--no-open"), (err: unknown) => {
        const message = (err as Error).message;
        assert.match(message, new RegExp(`^Cổng ${port} đang bị một chương trình khác dùng`));
        assert.ok(message.includes(`lsof -nP -iTCP:${port} -sTCP:LISTEN`), message);
        assert.match(message, /npx github:vinhmdev\/zano-relay web --port <cổng>\.$/);
        assert.doesNotMatch(message, /\bmake\b/, "an npx user has no clone: no make advice");
        // never send the owner to whatever holds the port: it may be a lookalike page (ADR-0007 §3)
        assert.doesNotMatch(message, /https?:\/\/|127\.0\.0\.1|localhost/);
        return CliModule.exitCodeFor(err) === 78;
      });
    }
    const off = await call(port, "POST", "/api/v1/shutdown", { body: {} });
    assert.equal(off.status, 202, off.body);
    assert.match(str(off.json?.message), /Mở lại bằng npx github:vinhmdev\/zano-relay web\.$/);
    assert.doesNotMatch(str(off.json?.message), /\bmake\b/);
    await running;
    assert.equal(exits.at(-1), 0, "exit 0, like Ctrl+C");
    assert.match(out.at(-1) ?? "", /Đã tắt trang cấu hình\. Mở lại: npx github:vinhmdev\/zano-relay web\.$/);
    assert.doesNotMatch(out.at(-1) ?? "", /\bmake\b/);
    await assert.rejects(call(port, "GET", "/api/v1/instances"), "the port is free again");
  }
  assert.equal(exits.length, 2);
  assert.ok(launchctl.every((c) => c.startsWith("print ")), "never a kickstart");
  assert.equal(fs.existsSync(path.join(DATA_DIR, "ui")), false, "no control file any more");
});

test("`web` is the command; `ui` and `ui link` are unknown commands (no alias), and help names only `web`", async () => {
  const out: string[] = [];
  const deps: CliDeps = {
    connect: async () => new FakeZaloClient(), loginQr: async () => new FakeZaloClient(), out: (t) => out.push(t),
    onSignal: () => () => {}, exit: () => {},
    launchdJobState: async () => null, launchdKickstart: async () => null, openUrl: async () => true,
  };
  for (const args of [["ui"], ["ui", "link"], ["ui", "--port", "8799"]]) {
    const program = CliModule.buildProgram(deps).exitOverride().configureOutput({ writeErr: () => {}, writeOut: () => {} });
    await assert.rejects(program.parseAsync(["node", "zano-relay", ...args]), (err: unknown) => {
      assert.equal((err as { code?: string }).code, "commander.unknownCommand", args.join(" "));
      return true;
    });
  }
  let help = "";
  const program = CliModule.buildProgram(deps).exitOverride().configureOutput({ writeOut: (t) => { help += t; }, writeErr: () => {} });
  await assert.rejects(program.parseAsync(["node", "zano-relay", "--help"]));
  assert.match(help, /^ {2}web \[options\] +Mở trang cấu hình \(đăng\s+nhập\s+bằng\s+QR,\s+đồng\s+bộ,\s+trạng\s+thái\)\s+tại\s+http:\/\/127\.0\.0\.1:8760\//m);
  assert.doesNotMatch(help, /^ {2}ui\b/m);
  assert.deepEqual(out, [], "nothing started");
});

test("F1 with the real launchd adapter: a temp HOME reads the live label through a PATH shim, never shows it as its own and never kickstarts it", async () => {
  // a fake `launchctl` first on PATH: it records every call and reports the owner's live default daemon (the plist
  // template's job: no HOME in its environment, so launchd runs it in the owner's home, never this test's)
  const shimDir = fs.mkdtempSync(path.join(home, "shim-"));
  const shimLog = path.join(shimDir, "calls.log");
  const printFile = path.join(shimDir, "print.txt");
  fs.writeFileSync(printFile, [
    `gui/${process.getuid?.() ?? 0}/${LABEL} = {`, "\tactive count = 1", `\tpath = ${OWNER_HOME}/Library/LaunchAgents/${LABEL}.plist`,
    "\ttype = LaunchAgent", "\tstate = running", "", "\tprogram = /usr/local/bin/node", "\targuments = {",
    "\t\t/usr/local/bin/node", "\t\t/opt/zano-relay/dist/cli.js", "\t\tdaemon", "\t\t--launchd", "\t}", "",
    "\tworking directory = /opt/zano-relay", "", "\tenvironment = {", "\t\tPATH => /usr/local/bin:/usr/bin:/bin",
    `\t\tXPC_SERVICE_NAME => ${LABEL}`, "\t}", "\tpid = 81828", "}", "",
  ].join("\n"));
  const shim = path.join(shimDir, "launchctl");
  fs.writeFileSync(shim, [
    "#!/bin/sh", `printf '%s\\n' "$*" >> '${shimLog}'`,
    `case "$1 $2" in "print gui/"*"/${LABEL}") cat '${printFile}'; exit 0 ;; print*) echo "Could not find service" >&2; exit 113 ;; esac`,
    "exit 0", "",
  ].join("\n"), { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${shimDir}:${oldPath ?? ""}`;
  const port = await freePort();
  const out: string[] = [];
  const exits: number[] = [];
  // no launchdJobState / launchdKickstart seams: the real LaunchdAdapter runs `launchctl`, which is the shim
  const deps: CliDeps = {
    connect: async () => new FakeZaloClient(), loginQr: async () => new FakeZaloClient(), out: (t) => out.push(t),
    onSignal: () => () => {}, exit: (code) => { exits.push(code); }, openUrl: async () => true,
  };
  try {
    await CliModule.buildProgram(deps).exitOverride().parseAsync(["node", "zano-relay", "instance", "status", "--json"]);
    const cliStatus = JSON.parse(out.pop() ?? "{}") as { launchd?: { loaded?: boolean; pid?: number | null }; isLaunchdLabelUsedElsewhere?: boolean };
    assert.deepEqual(cliStatus.launchd, { loaded: false, running: false, pid: null }, "CLI status: not this HOME's job");
    assert.equal(cliStatus.isLaunchdLabelUsedElsewhere, true);

    const running = CliModule.buildProgram(deps).exitOverride().parseAsync(["node", "zano-relay", "web", "--port", String(port), "--no-open"]);
    let ready = false;
    for (let i = 0; i < 200 && !ready; i++) {
      try {
        ready = (await call(port, "GET", "/api/v1/instances")).status === 200;
      } catch { await new Promise((r) => setTimeout(r, 10)); }
    }
    assert.ok(ready, "web did not start");
    const status = await call(port, "GET", "/api/v1/instances/default/status");
    assert.equal(status.json?.daemon?.state, "not_installed");
    assert.equal(status.json?.daemon?.pid, null);
    assert.doesNotMatch(status.body, /81828/, "the live pid is never shown");
    const restart = await call(port, "POST", "/api/v1/instances/default/daemon/restart", { body: {} });
    assert.equal(restart.status, 409);
    assert.equal(restart.json?.error?.code, "daemon_not_installed");
    assert.equal((await call(port, "POST", "/api/v1/shutdown", { body: {} })).status, 202);
    await running;
    assert.deepEqual(exits, [0]);

    const calls = fs.readFileSync(shimLog, "utf8").trim().split("\n");
    assert.ok(calls.length >= 3, calls.join(" | "));
    assert.ok(calls.every((c) => c.startsWith("print gui/")), `only reads: ${calls.join(" | ")}`);
    assert.ok(!calls.some((c) => /kickstart|bootout|bootstrap|kill|stop/.test(c)), "never kickstarts or stops the live label");
  } finally {
    process.env.PATH = oldPath;
  }
});

test("login: QR shown, scanned, new session saved (0600) with no backup; the daemon restart uses launchctl kickstart -k", async () => {
  SessionFileRepository.saveSession(path.join(DATA_DIR, "session.json"), { imei: "imei-old", userAgent: "UA", cookie: [] });
  const qr = qrDriver();
  const s = await start({ driver: qr.driver, launchd: ownJob({ pid: 4242 }) });
  try {
    const refused = await s.api("POST", "/instances/default/login", {});
    assert.equal(refused.status, 409);
    assert.equal(refused.json?.error?.code, "session_valid_use_force");
    // another live process holds login.lock (a terminal `login`, another page): named in npx terms, never make
    const lockFile = path.join(DATA_DIR, "login.lock");
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.ppid }), { mode: 0o600 });
    const held = await s.api("POST", "/instances/default/login", { force: true });
    assert.equal(held.json?.error?.code, "login_in_progress");
    assert.match(str(held.json?.error?.message), new RegExp(`\\(pid ${process.ppid}: một trang cấu hình khác đang chạy, hoặc lệnh login, logout hay delete-data trong terminal\\)`));
    assert.doesNotMatch(str(held.json?.error?.message), /\bmake\b/);
    fs.rmSync(lockFile);
    const started = await s.api("POST", "/instances/default/login", { force: true });
    assert.equal(started.status, 202, started.body);
    assert.equal((await s.api("POST", "/instances/default/login", { force: true })).json?.error?.code, "login_in_progress");
    assert.ok(fs.existsSync(path.join(DATA_DIR, "login.lock")), "the CLI's login lock is held");
    const png = await call(s.server.port, "GET", "/api/v1/instances/default/login/qr");
    assert.equal(png.status, 200);
    assert.equal(png.headers["content-type"], "image/png");
    assert.equal(png.headers["cache-control"], "no-store");
    qr.scan();
    let state: Json = {};
    for (let i = 0; i < 50; i++) {
      state = (await s.api("GET", "/instances/default/login", undefined)).json;
      if (str(state.login?.status) === "succeeded") break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(state.login?.status, "succeeded");
    assert.equal(state.login?.scanned_by, "Chủ tài khoản");
    assert.equal(state.can_restart_daemon, true);
    assert.equal(state.login?.session_backup_file, null, "no backup of the old session (owner decision 2026-12-11)");
    assert.deepEqual(fs.readdirSync(DATA_DIR).filter((n) => /^session-backup-|\.tmp$/.test(n)), []);
    assert.match(fs.readFileSync(path.join(DATA_DIR, "session.json"), "utf8"), /imei-new/);
    assert.equal(fs.statSync(path.join(DATA_DIR, "session.json")).mode & 0o777, 0o600);
    assert.equal(fs.existsSync(path.join(DATA_DIR, "login.lock")), false, "lock released");
    assert.equal((await s.api("GET", "/instances/default/login/qr", undefined)).status, 404, "no QR once scanned");

    const restart = await s.api("POST", "/instances/default/daemon/restart", {});
    assert.equal(restart.status, 202);
    assert.deepEqual(restart.json, { launchd_label: LABEL, exit_code: 0, running: true, pid: 4242 });
    assert.deepEqual(s.kicks, [LABEL]);
  } finally {
    await s.server.close();
  }
  const none = await start({ launchd: { loaded: false, running: false, pid: null } });
  try {
    const r = await none.api("POST", "/instances/default/daemon/restart", {});
    assert.equal(r.status, 409);
    assert.equal(r.json?.error?.code, "daemon_not_installed");
    // a saved session Zalo has not refused: the card offers Bật lại, so the advice is the page's own action, never make
    assert.match(str(r.json?.error?.message), /chưa được cài, nên không có gì để khởi động lại\. Bấm Bật lại ở thẻ Nghe tin mới để cài và chạy nó\.$/);
    assert.doesNotMatch(str(r.json?.error?.message), /\bmake\b/);
    // no session: the card has no Bật lại (needs_login), so the advice is the QR login that installs the listener
    const sessionFile = path.join(DATA_DIR, "session.json");
    fs.renameSync(sessionFile, `${sessionFile}.aside`);
    try {
      const noSession = await none.api("POST", "/instances/default/daemon/restart", {});
      assert.equal(noSession.json?.error?.code, "daemon_not_installed");
      assert.match(str(noSession.json?.error?.message), /Đăng nhập bằng mã QR trước: tiến trình nền tự cài khi đăng nhập xong\.$/);
      assert.doesNotMatch(str(noSession.json?.error?.message), /Bật lại|\bmake\b/);
    } finally {
      fs.renameSync(`${sessionFile}.aside`, sessionFile);
    }
    assert.deepEqual(none.kicks, []);
  } finally {
    await none.server.close();
  }
  // no launchd (not macOS): the card says unsupported and install is refused, so the advice is the CLI daemon
  const noLaunchd = await start({ launchd: null });
  try {
    const r = await noLaunchd.api("POST", "/instances/default/daemon/restart", {});
    assert.equal(r.status, 409);
    assert.equal(r.json?.error?.code, "daemon_not_installed");
    assert.match(str(r.json?.error?.message), /Chạy tay: npx github:vinhmdev\/zano-relay daemon\.$/);
    assert.doesNotMatch(str(r.json?.error?.message), /Bật lại|\bmake\b/);
    assert.deepEqual(noLaunchd.kicks, []);
  } finally {
    await noLaunchd.server.close();
  }
});

test("login that fails after Zalo sent the credentials leaves the saved session as it was: no backup, no temp file", async () => {
  const sessionFile = path.join(DATA_DIR, "session.json");
  SessionFileRepository.saveSession(sessionFile, { imei: "imei-old", userAgent: "UA", cookie: [] });
  const before = fs.readFileSync(sessionFile, "utf8");
  const driver: QrLoginDriver = async (hooks) => {
    await hooks.onQr(PNG);
    hooks.onScanned("Chủ tài khoản");
    hooks.onCredentials({ imei: "imei-new", userAgent: "UA", cookie: [] });
    throw new Error("Zalo không trả thông tin tài khoản");
  };
  const s = await start({ driver });
  try {
    assert.equal((await s.api("POST", "/instances/default/login", { force: true })).status, 202);
    let state: Json = {};
    for (let i = 0; i < 50; i++) {
      state = (await s.api("GET", "/instances/default/login", undefined)).json;
      if (str(state.login?.status) === "failed") break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(state.login?.status, "failed");
    assert.equal(fs.readFileSync(sessionFile, "utf8"), before, "old session untouched");
    assert.deepEqual(fs.readdirSync(DATA_DIR).filter((n) => /^session-backup-|\.tmp$/.test(n)), []);
  } finally {
    await s.server.close();
  }
});

test("F1: the live label of another HOME, config or data dir is never this instance's, and one whose arguments cannot be read is unknown: not shown, restart answers 409 and never kickstarts", async () => {
  const live: Array<[string, LaunchdJobState]> = [
    // the owner's real daemon: the plist sets no HOME, launchd gives it the owner's home (never this test's HOME)
    ["the owner's live job (another HOME)", launchdJob({ pid: 81828 })],
    // the same HOME and config, but a scratch data dir: another database, another daemon
    ["the same config, another data dir", launchdJob({ pid: 81829, home, dataDir: path.join(home, "scratch-data") })],
  ];
  for (const [why, job] of live) {
    const s = await start({ launchd: job });
    try {
      const status = await s.api("GET", "/instances/default/status");
      assert.equal(status.json?.daemon?.state, "not_installed", why);
      assert.equal(status.json?.daemon?.pid, null, `${why}: its pid is never shown`);
      assert.equal(status.json?.daemon?.is_label_used_elsewhere, true, why);
      assert.doesNotMatch(status.body, /8182\d/, why);
      assert.equal((await s.api("GET", "/instances")).json?.instances?.[0]?.daemon_state, "not_installed", why);
      assert.equal((await s.api("GET", "/instances/default/login")).json?.can_restart_daemon, false, why);
      const restart = await s.api("POST", "/instances/default/daemon/restart", {});
      assert.equal(restart.status, 409, why);
      assert.equal(restart.json?.error?.code, "daemon_not_installed", why);
      assert.match(str(restart.json?.error?.message), /đang được một bản cài khác dùng/, why);
      assert.match(str(restart.json?.error?.message), /nên trang không đụng tới job đó\. Xem: launchctl print gui\/\$\(id -u\)\/local\.zano-relay\.daemon\.$/, why);
      assert.doesNotMatch(str(restart.json?.error?.message), /\bmake\b|Bật lại|daemon-install/, `${why}: never advice that would replace that job (QA 51b7e43 finding 2)`);
      assert.deepEqual(s.kicks, [], `${why}: never kickstarted`);
    } finally {
      await s.server.close();
    }
  }
  // a job whose arguments cannot be read (none shown, or a form the check does not know): unknown, not "another config"
  const unreadable: Array<[string, LaunchdJobState]> = [
    ["no arguments in launchctl print", { loaded: true, running: true, pid: 81830 }],
    ["an unknown short option", { loaded: true, running: true, pid: 81831, job: { plistPath: null, arguments: ["node", "/r/dist/cli.js", "-x", "daemon"], environment: { HOME: home }, workingDirectory: "/r" } }],
  ];
  // QA 51b7e43 finding 3: launchctl print timing out or failing with anything but 113 (no such job) is unknown too
  for (const code of [5, 124]) {
    const state = await LaunchdAdapter.jobState(LABEL, async () => ({ code, stdout: "" }), "darwin", 501);
    assert.ok(state);
    unreadable.push([`launchctl print exit ${code}`, state]);
  }
  for (const [why, job] of unreadable) {
    const s = await start({ launchd: job });
    try {
      const status = await s.api("GET", "/instances/default/status");
      assert.equal(status.json?.daemon?.state, "unknown", why);
      assert.equal(status.json?.daemon?.pid, null, why);
      assert.equal(status.json?.daemon?.is_job_unreadable, true, why);
      assert.equal(status.json?.daemon?.is_label_used_elsewhere, false, why);
      assert.doesNotMatch(status.body, /8183\d/, why);
      assert.equal((await s.api("GET", "/instances/default/login")).json?.can_restart_daemon, false, why);
      const restart = await s.api("POST", "/instances/default/daemon/restart", {});
      assert.equal(restart.status, 409, why);
      assert.equal(restart.json?.error?.code, "daemon_unknown", why);
      assert.match(str(restart.json?.error?.message), /Không đọc được nhãn launchd .* chạy config nào \(launchctl print lỗi/, why);
      assert.doesNotMatch(str(restart.json?.error?.message), /config hoặc thư mục dữ liệu khác/, why);
      assert.deepEqual(s.kicks, [], `${why}: never kickstarted`);
    } finally {
      await s.server.close();
    }
  }
  // the instance's own job (its plist points at this HOME's config and data dir): shown and restartable
  const own = await start({ launchd: ownJob({ pid: 4243 }) });
  try {
    const status = await own.api("GET", "/instances/default/status");
    assert.equal(status.json?.daemon?.state, "waiting");
    assert.equal(status.json?.daemon?.pid, 4243);
    assert.equal(status.json?.daemon?.is_label_used_elsewhere, false);
    assert.equal((await own.api("POST", "/instances/default/daemon/restart", {})).status, 202);
    assert.deepEqual(own.kicks, [LABEL]);
  } finally {
    await own.server.close();
  }
});

test("login: Ctrl+C (close) stops a waiting QR login and releases the lock", async () => {
  const qr = qrDriver();
  const s = await start({ driver: qr.driver });
  assert.equal((await s.api("POST", "/instances/default/login", { force: true })).status, 202);
  await s.server.close();
  assert.equal(fs.existsSync(path.join(DATA_DIR, "login.lock")), false);
});

test("session truth (QA F4): a saved session Zalo refused reads 'Đã bị đăng xuất' on status, instances and login; a QR login clears it", async () => {
  SessionFileRepository.saveSession(path.join(DATA_DIR, "session.json"), { imei: "imei-old", userAgent: "UA", cookie: [] });
  const refusedAt = Date.now() + 5;
  await new Promise((r) => setTimeout(r, 10));
  SessionCheckRepository.write(DATA_DIR, { verdict: "refused", at: refusedAt, reason: "login_failed" });
  const qr = qrDriver();
  const s = await start({ driver: qr.driver, launchd: ownJob({ running: false }) });
  try {
    const hhmm = new Date(refusedAt).toTimeString().slice(0, 5);
    const expected = { code: "logged_out", text: `Đã bị đăng xuất (Zalo huỷ phiên lúc ${hhmm})`, refused_at: refusedAt };

    const status = await s.api("GET", "/instances/default/status", undefined);
    assert.equal(status.status, 200, status.body);
    assert.equal(status.json?.session?.file_state, "saved", "the file is there (QA f61147f finding 6: not \"logged_in\")");
    assert.equal(status.json?.session?.state, "refused");
    assert.equal(status.json?.session?.refused_at, refusedAt);
    assert.deepEqual(status.json?.session?.login_state, expected);

    const list = await s.api("GET", "/instances", undefined);
    const mine = list.json?.instances?.[0];
    assert.equal(mine?.session_check_state, "refused");
    assert.deepEqual(mine?.login_state, expected);

    const before = await s.api("GET", "/instances/default/login", undefined);
    assert.deepEqual(before.json?.login_state, expected);

    const started = await s.api("POST", "/instances/default/login", {});
    assert.equal(started.status, 202, `a refused session needs no force: ${started.body}`);
    qr.scan();
    let state: Json = {};
    for (let i = 0; i < 50; i++) {
      state = (await s.api("GET", "/instances/default/login", undefined)).json;
      if (str(state.login?.status) === "succeeded") break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(state.login?.status, "succeeded");
    assert.equal(state.session_check_state, "valid");
    assert.deepEqual(state.login_state, { code: "saved_stopped", text: "Có phiên đã lưu, dịch vụ đang dừng", refused_at: null },
      "a newer login clears the refusal; with the daemon stopped it never says 'Đã đăng nhập'");
    assert.equal(SessionCheckRepository.read(DATA_DIR)?.verdict, "accepted");
  } finally {
    await s.server.close();
    fs.rmSync(path.join(DATA_DIR, SessionCheckRepository.FILE_NAME), { force: true });
  }
});

test("QA f61147f finding 1: Zalo refusing the session after a QR login in this `web` resets the login card; restart is not offered on a refused session", async () => {
  const qr = qrDriver();
  const s = await start({ driver: qr.driver, launchd: ownJob({ running: false }) });
  try {
    assert.equal((await s.api("POST", "/instances/default/login", { force: true })).status, 202);
    qr.scan();
    let state: Json = {};
    for (let i = 0; i < 50 && str(state.login?.status) !== "succeeded"; i++) {
      await new Promise((r) => setTimeout(r, 10));
      state = (await s.api("GET", "/instances/default/login", undefined)).json;
    }
    assert.equal(state.login?.status, "succeeded");
    assert.equal(state.can_restart_daemon, true, "the new session: the daemon should be restarted to use it");
    // later, while `web` still runs, Zalo refuses the new session (the daemon records the verdict)
    await new Promise((r) => setTimeout(r, 5));
    SessionCheckRepository.write(DATA_DIR, { verdict: "refused", at: Date.now(), reason: "kicked" });
    const after = (await s.api("GET", "/instances/default/login", undefined)).json;
    assert.equal(after.session_check_state, "refused");
    assert.equal(after.login_state?.code, "logged_out");
    assert.equal(after.login?.status, "idle", "the refusal is newer than the login: the card offers a new login, not 'succeeded'");
    assert.equal(after.can_restart_daemon, false, "restarting the daemon on a refused session is not offered");
    // QA 51b7e43: the server refuses it too, under the same rule, and never kickstarts
    const restart = await s.api("POST", "/instances/default/daemon/restart", {});
    assert.equal(restart.status, 409, restart.body);
    assert.equal(restart.json?.error?.code, "session_refused");
    assert.match(str(restart.json?.error?.message), /Đăng nhập lại/);
    assert.deepEqual(s.kicks, [], "no kickstart on a refused session");
    // a new login needs no force; once it succeeds (this fake's QR is already scanned) the restart is offered again
    const again = await s.api("POST", "/instances/default/login", {});
    assert.equal(again.status, 202, again.body);
    let next: Json = {};
    for (let i = 0; i < 50 && str(next.login?.status) !== "succeeded"; i++) {
      await new Promise((r) => setTimeout(r, 10));
      next = (await s.api("GET", "/instances/default/login", undefined)).json;
    }
    assert.equal(next.login?.status, "succeeded");
    assert.equal(next.session_check_state, "valid");
    assert.equal(next.can_restart_daemon, true);
  } finally {
    await s.server.close();
    fs.rmSync(path.join(DATA_DIR, SessionCheckRepository.FILE_NAME), { force: true });
    fs.rmSync(path.join(DATA_DIR, "session.json"), { force: true });
  }
});

test("login gate (QA F4 nit): a refusal only in daemon.log (no session-check.json yet) is enough to log in again without force", async () => {
  SessionFileRepository.saveSession(path.join(DATA_DIR, "session.json"), { imei: "imei-old", userAgent: "UA", cookie: [] });
  const logDir = path.join(home, "Library", "Logs", "zano-relay");
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(path.join(logDir, "daemon.log"), `${new Date(Date.now() + 60_000).toISOString()} ERROR Không đăng nhập được bằng phiên đã lưu: x\n`);
  const qr = qrDriver();
  const s = await start({ driver: qr.driver });
  try {
    assert.equal(fs.existsSync(path.join(DATA_DIR, SessionCheckRepository.FILE_NAME)), false);
    assert.equal((await s.api("GET", "/instances/default/status")).json?.session?.login_state?.code, "logged_out");
    const started = await s.api("POST", "/instances/default/login", {});
    assert.equal(started.status, 202, started.body);
  } finally {
    await s.server.close();
    fs.rmSync(logDir, { recursive: true, force: true });
    fs.rmSync(path.join(DATA_DIR, "session.json"), { force: true });
  }
});

test("status, sync runs, phone sync queued for the daemon, ping targets and agent apps; no secret leaves the server", async () => {
  const s = await start({ launchd: ownJob({ pid: 77 }) });
  try {
    const run = await s.api("POST", "/instances/default/sync-runs", { scope: "contacts" });
    assert.equal(run.status, 202, run.body);
    let view: Json = {};
    // real pacing (pacing.min_delay_ms ≥ 1500 between Zalo calls): a contacts sync takes a few seconds
    for (let i = 0; i < 300; i++) {
      view = (await s.api("GET", `/instances/default/sync-runs/${str(run.json?.id)}`, undefined)).json;
      if (str(view.status) !== "running") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(view.status, "done", JSON.stringify(view));
    const sync = await s.api("GET", "/instances/default/sync", undefined);
    assert.equal(sync.status, 200);
    assert.ok(sync.json?.last_sync_finished_at);

    const status = await s.api("GET", "/instances/default/status", undefined);
    assert.equal(status.status, 200);
    assert.equal(status.json?.daemon?.state, "waiting", "launchd runs it but it holds no lease");
    assert.equal(status.json?.is_draft_feature_ready, true);
    assert.equal(status.json?.pending_draft_count, 0);
    assert.equal(status.json?.send?.source, "database", "the defaults come from the database since per-conversation modes");
    assert.equal(status.json?.webhook?.url_masked, "https://hooks.example.com/…abcd");

    // the daemon holds the listener: a phone sync is queued for it, and another one is refused while it waits
    const db = DatabaseAdapter.openDatabase(path.join(DATA_DIR, "zano-relay.db"));
    try {
      const accountId = one<{ id: number }>(db, "SELECT id FROM accounts").id;
      new ListenerLeaseRepository(db).acquire(accountId, { holderId: "fake-daemon", holderKind: "daemon", pid: process.pid, hostname: "test" });
    } finally {
      db.close();
    }
    const phone = await s.api("POST", "/instances/default/phone-sync-requests", { since: "3d" });
    assert.equal(phone.status, 202, phone.body);
    assert.equal(phone.json?.status, "queued");
    assert.equal(phone.json?.run_by, "daemon");
    assert.equal((await s.api("POST", "/instances/default/phone-sync-requests", {})).status, 409);
    assert.equal((await s.api("GET", `/instances/default/phone-sync-requests/${str(phone.json?.id)}`, undefined)).json?.status, "queued");
    assert.equal(s.client.count("syncMessages"), 0, "the UI never ran it");
    assert.equal((await s.api("GET", "/instances/default/status", undefined)).json?.daemon?.state, "running");

    const pings = await s.api("GET", "/instances/default/ping-targets", undefined);
    assert.equal(pings.json?.items?.[0]?.url_masked, "https://hooks.example.com/…abcd");
    assert.equal(pings.json?.is_import_pending, true);

    fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: { "zano-relay": { type: "stdio", command: "npx", args: ["-y", "github:vinhmdev/zano-relay", "--instance", "default", "mcp"], env: {} } } }));
    const apps = await s.api("GET", "/agent-apps", undefined);
    const claude = Object.values(apps.json?.apps ?? {}).find((a) => str(a.app_id) === "claude_code");
    assert.equal(claude?.entries?.[0]?.status, "current");
    const masked = await s.api("GET", "/agent-apps/cursor/snippet?instance=default&transport=http", undefined);
    assert.equal(masked.status, 200);
    assert.match(str(masked.json?.text_masked), /zr_…9f2c/);
    assert.equal(masked.json?.is_complete, false);
    assert.equal(str(masked.json?.full_snippet_command), "npx github:vinhmdev/zano-relay agent-app snippet cursor --transport http");
    const stdio = await s.api("GET", "/agent-apps/cursor/snippet?instance=default", undefined);
    assert.equal(stdio.json?.is_complete, true, "stdio carries no secret: the page may copy it as shown");
    assert.equal(str(stdio.json?.full_snippet_command), "npx github:vinhmdev/zano-relay agent-app snippet cursor");
    assert.equal(stdio.json?.action, "paste_into_file");
    assert.equal(stdio.json?.file_path, path.join(home, ".cursor", "mcp.json"));
    assert.equal(stdio.json?.file_key, "mcpServers");
    assert.equal(stdio.json?.entry_name, "zano-relay", "the page takes the server name from here, never re-derives it");
    assert.match(str(stdio.json?.text_masked), /"command": "npx"/);
    const bots = await s.api("GET", "/agent-apps/orca/bots", undefined);
    assert.deepEqual(bots.json, { bot_names: ["Bot Manager"], is_list_available: true });
    assert.equal((await s.api("GET", "/agent-apps/orca/snippet?instance=default", undefined)).status, 422, "no bot, no command");
    const orca = await s.api("GET", `/agent-apps/orca/snippet?instance=default&bot=${encodeURIComponent("Bot Manager")}`, undefined);
    assert.equal(str(orca.json?.text_masked), "orca bot tools add 'npx -y github:vinhmdev/zano-relay --instance default mcp' --name zano-relay --bot 'Bot Manager'");
    assert.equal(orca.json?.action, "run_command");
    assert.equal((await s.api("GET", "/agent-apps/nope/snippet?instance=default", undefined)).status, 404);

    for (const p of ["/instances", "/instances/default/status", "/instances/default/ping-targets", "/agent-apps", "/agent-apps/cursor/snippet?instance=default&transport=http"]) {
      const body = (await s.api("GET", p, undefined)).body;
      assert.doesNotMatch(body, /S3CRET|a{36}|imei/, p);
    }
    assert.equal((await s.api("GET", "/instances/nope/status", undefined)).status, 404);
  } finally {
    await s.server.close();
  }
  const db = DatabaseAdapter.openDatabase(path.join(DATA_DIR, "zano-relay.db"));
  try {
    assert.equal(one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM phone_sync_requests WHERE status = 'queued'").n, 1);
  } finally {
    db.close();
  }
});

test("phone sync range (ADR-0009): since=all is stored as 0 and run by the page with progress; a bad or future start is 422 and nothing runs", async () => {
  const s = await start();
  s.client.phoneIdLookups = 1;
  try {
    // the instance opens (and migrates) its database; then an account, and no listener holder or open request left
    // by an earlier test, so the page runs this one itself
    assert.equal((await s.api("GET", "/instances/default/sync", undefined)).status, 200);
    const db = DatabaseAdapter.openDatabase(path.join(DATA_DIR, "zano-relay.db"));
    try {
      new SaveAccountUseCase(db).ensureAccount(s.client.ownId);
      db.exec("DELETE FROM listener_leases; UPDATE phone_sync_requests SET status = 'cancelled' WHERE status IN ('queued', 'running')");
    } finally {
      db.close();
    }
    for (const bad of ["30 ngày", "2099-01-01", "30000d", "al", ""]) {
      const r = await s.api("POST", "/instances/default/phone-sync-requests", { since: bad });
      assert.equal(r.status, 422, `${bad}: ${r.body}`);
      assert.equal(r.json?.error?.code, "invalid_request", bad);
    }
    assert.equal(s.client.count("syncMessages"), 0);

    const started = await s.api("POST", "/instances/default/phone-sync-requests", { since: "all" });
    assert.equal(started.status, 202, started.body);
    assert.equal(started.json?.since_ms, 0);
    assert.equal(started.json?.run_by, "ui", "no daemon holds the listener: the page runs it");
    let view: Json = {};
    // real pacing (≥ 1.5 s between Zalo calls): the account, the sync request and one id lookup take a few seconds
    for (let i = 0; i < 300; i++) {
      view = (await s.api("GET", `/instances/default/phone-sync-requests/${str(started.json?.id)}`, undefined)).json;
      if (str(view.status) !== "running") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(view.status, "done", JSON.stringify(view));
    assert.deepEqual(s.client.calls.filter((c) => c.method === "syncMessages").map((c) => c.args[0]), [0]);
    assert.equal(view.progress?.stage, "saving");
    assert.equal(view.progress?.phone_status, "confirmed");
    assert.equal(view.progress?.conversations_total, 2);
    assert.equal(view.progress?.messages_received, 3);
    assert.equal(view.progress?.id_lookups, 1);
    assert.equal(typeof view.progress?.updated_at, "number");
    assert.equal(view.result?.messages_new, 3);
  } finally {
    await s.server.close();
  }
});

test("a running page phone sync is found again by GET /phone-sync-requests; a second start says this page is pulling, never 'another process' (QA df55bfe #1)", async () => {
  const s = await start();
  let release!: () => void;
  s.client.phoneGate = new Promise<void>((r) => { release = r; });
  try {
    assert.equal((await s.api("GET", "/instances/default/sync", undefined)).status, 200);
    const db = DatabaseAdapter.openDatabase(path.join(DATA_DIR, "zano-relay.db"));
    try {
      new SaveAccountUseCase(db).ensureAccount(s.client.ownId);
      db.exec("DELETE FROM listener_leases; UPDATE phone_sync_requests SET status = 'cancelled' WHERE status IN ('queued', 'running')");
    } finally {
      db.close();
    }
    assert.equal((await s.api("GET", "/instances/default/phone-sync-requests", undefined)).json?.open_request, null);
    const started = await s.api("POST", "/instances/default/phone-sync-requests", { since: "all" });
    assert.equal(started.status, 202, started.body);
    // wait until the phone sync is in flight (it holds the lease and the sync lock)
    for (let i = 0; i < 300 && s.client.count("syncMessages") === 0; i++) await new Promise((r) => setTimeout(r, 20));

    const open = await s.api("GET", "/instances/default/phone-sync-requests", undefined);
    assert.equal(open.status, 200);
    assert.equal(open.json?.open_request?.id, started.json?.id);
    assert.equal(open.json?.open_request?.status, "running");
    assert.equal(open.json?.open_request?.since_ms, 0);

    const again = await s.api("POST", "/instances/default/phone-sync-requests", { since: "7d" });
    assert.equal(again.status, 409);
    assert.equal(again.json?.error?.code, "busy");
    assert.equal(again.json?.error?.message, "Trang này đang kéo lịch sử từ điện thoại (khoảng toàn bộ lịch sử), chờ xong.");
    assert.doesNotMatch(again.body, /tiến trình khác|Dừng nó/);
  } finally {
    release();
    await s.server.close();
  }
});

test("a second 'Đồng bộ ngay' while this page syncs names this page, never 'another sync (pid <own>)'; same while this page pulls from the phone (QA df55bfe #3)", async () => {
  const s = await start();
  let releaseFriends!: () => void;
  let releasePhone!: () => void;
  s.client.friendsGate = new Promise<void>((r) => { releaseFriends = r; });
  s.client.phoneGate = new Promise<void>((r) => { releasePhone = r; });
  const waitFor = async (done: () => boolean) => { for (let i = 0; i < 300 && !done(); i++) await new Promise((r) => setTimeout(r, 20)); };
  try {
    assert.equal((await s.api("GET", "/instances/default/sync", undefined)).status, 200);
    const db = DatabaseAdapter.openDatabase(path.join(DATA_DIR, "zano-relay.db"));
    try {
      new SaveAccountUseCase(db).ensureAccount(s.client.ownId);
      db.exec("DELETE FROM listener_leases; UPDATE phone_sync_requests SET status = 'cancelled' WHERE status IN ('queued', 'running'); UPDATE sync_runs SET status = 'error' WHERE status = 'running'");
    } finally {
      db.close();
    }
    const first = await s.api("POST", "/instances/default/sync-runs", { scope: "contacts" });
    assert.equal(first.status, 202, first.body);
    await waitFor(() => s.client.count("getAllFriends") > 0);
    const again = await s.api("POST", "/instances/default/sync-runs", { scope: "contacts" });
    assert.equal(again.status, 409);
    assert.equal(again.json?.error?.code, "busy");
    assert.equal(again.json?.error?.message, `Đồng bộ ngay trên trang này đang chạy (lần #${str(first.json?.id)}), chờ xong.`);
    assert.doesNotMatch(again.body, new RegExp(`pid ${process.pid}|khác`));
    releaseFriends();
    // real pacing (pacing.min_delay_ms ≥ 1500 between Zalo calls): the contacts sync takes a few seconds
    let view: Json = {};
    for (let i = 0; i < 300; i++) {
      view = (await s.api("GET", `/instances/default/sync-runs/${str(first.json?.id)}`, undefined)).json;
      if (str(view.status) !== "running") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(view.status, "done", JSON.stringify(view));

    const phone = await s.api("POST", "/instances/default/phone-sync-requests", { since: "all" });
    assert.equal(phone.status, 202, phone.body);
    await waitFor(() => s.client.count("syncMessages") > 0);
    const during = await s.api("POST", "/instances/default/sync-runs", { scope: "contacts" });
    assert.equal(during.status, 409);
    assert.match(str(during.json?.error?.message), /^Trang này đang kéo lịch sử từ điện thoại \(lần #\d+\), chờ xong rồi đồng bộ\.$/);
  } finally {
    releaseFriends();
    releasePhone();
    await s.server.close();
  }
});

test("a page phone sync is listed as a phone sync with its range, and its request names the run (QA df55bfe #4)", async () => {
  const s = await start();
  try {
    assert.equal((await s.api("GET", "/instances/default/sync", undefined)).status, 200);
    const db = DatabaseAdapter.openDatabase(path.join(DATA_DIR, "zano-relay.db"));
    try {
      new SaveAccountUseCase(db).ensureAccount(s.client.ownId);
      db.exec("DELETE FROM listener_leases; UPDATE phone_sync_requests SET status = 'cancelled' WHERE status IN ('queued', 'running'); UPDATE sync_runs SET status = 'error' WHERE status = 'running'");
    } finally {
      db.close();
    }
    const asked = Date.now();
    const started = await s.api("POST", "/instances/default/phone-sync-requests", { since: "7d" });
    assert.equal(started.status, 202, started.body);
    let request: Json = {};
    for (let i = 0; i < 300; i++) {
      request = (await s.api("GET", `/instances/default/phone-sync-requests/${str(started.json?.id)}`, undefined)).json;
      if (str(request.status) !== "running") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(request.status, "done", JSON.stringify(request));
    assert.equal(typeof request.run_id, "number");
    type Row = Record<string, unknown>;
    const runs = (await s.api("GET", "/instances/default/sync", undefined)).json?.recent_runs as unknown as Row[];
    const run = runs.find((r) => r.id === (request.run_id as unknown));
    assert.ok(run, JSON.stringify(runs));
    assert.equal(run.phone_sync, true);
    assert.equal(run.phone_since_ms, request.since_ms);
    const since = Number(request.since_ms);
    assert.ok(Math.abs(asked - 7 * 86_400_000 - since) < 5_000, `since ${since} is 7 days before the request`);
    assert.ok(runs.some((r) => r.phone_sync === false), JSON.stringify(runs));
    assert.ok(runs.filter((r) => r.phone_sync === false).every((r) => r.phone_since_ms === null), "a sync that is not a phone sync has no range");
    const failed = (await s.api("GET", "/instances/default/phone-sync-requests", undefined)).json?.recent_requests as unknown as Row[];
    assert.ok(failed.every((r) => r.id !== (request.id as unknown) && (r.status === "error" || r.status === "cancelled")), "only failed requests, never this done one");
  } finally {
    await s.server.close();
  }
});

test("a phone pull asked while this page's 'Đồng bộ ngay' runs is 409 'Trang này đang đồng bộ', and no error row is stored (QA df55bfe #3, round 2)", async () => {
  const s = await start();
  let releaseFriends!: () => void;
  s.client.friendsGate = new Promise<void>((r) => { releaseFriends = r; });
  const rows = (): number => {
    const db = DatabaseAdapter.openDatabase(path.join(DATA_DIR, "zano-relay.db"));
    try {
      return (db.prepare("SELECT COUNT(*) AS n FROM phone_sync_requests").get() as { n: number }).n;
    } finally {
      db.close();
    }
  };
  try {
    assert.equal((await s.api("GET", "/instances/default/sync", undefined)).status, 200);
    const db = DatabaseAdapter.openDatabase(path.join(DATA_DIR, "zano-relay.db"));
    try {
      new SaveAccountUseCase(db).ensureAccount(s.client.ownId);
      db.exec("DELETE FROM listener_leases; UPDATE phone_sync_requests SET status = 'cancelled' WHERE status IN ('queued', 'running'); UPDATE sync_runs SET status = 'error' WHERE status = 'running'");
    } finally {
      db.close();
    }
    const sync = await s.api("POST", "/instances/default/sync-runs", { scope: "contacts" });
    assert.equal(sync.status, 202, sync.body);
    for (let i = 0; i < 300 && s.client.count("getAllFriends") === 0; i++) await new Promise((r) => setTimeout(r, 20));
    const before = rows();
    const phone = await s.api("POST", "/instances/default/phone-sync-requests", { since: "7d" });
    assert.equal(phone.status, 409, phone.body);
    assert.equal(phone.json?.error?.code, "busy");
    assert.equal(phone.json?.error?.message, `Trang này đang đồng bộ (lần #${str(sync.json?.id)}), chờ xong rồi kéo từ điện thoại.`);
    assert.doesNotMatch(phone.body, new RegExp(`pid ${process.pid}|khác`));
    assert.equal(rows(), before, "the refused request is not stored");
    assert.equal(s.client.count("syncMessages"), 0, "the phone was never asked");
    // the other direction (a page phone pull running, then 'Đồng bộ ngay') is the QA df55bfe #3 test above
  } finally {
    releaseFriends();
    await s.server.close();
  }
});

test("Đăng xuất while this page pulls from the phone stops the pull at once: the request and its run end, the listener is free", async () => {
  const s = await start();
  // the phone never answers: only the logout can end this pull
  s.client.phoneGate = new Promise<void>(() => {});
  const waitFor = async (done: () => boolean | Promise<boolean>) => { for (let i = 0; i < 300 && !(await done()); i++) await new Promise((r) => setTimeout(r, 20)); };
  try {
    assert.equal((await s.api("GET", "/instances/default/sync", undefined)).status, 200);
    const db = DatabaseAdapter.openDatabase(path.join(DATA_DIR, "zano-relay.db"));
    try {
      new SaveAccountUseCase(db).ensureAccount(s.client.ownId);
      db.exec("DELETE FROM listener_leases; UPDATE phone_sync_requests SET status = 'cancelled' WHERE status IN ('queued', 'running'); UPDATE sync_runs SET status = 'error' WHERE status = 'running'");
    } finally {
      db.close();
    }
    const started = await s.api("POST", "/instances/default/phone-sync-requests", { since: "all" });
    assert.equal(started.status, 202, started.body);
    await waitFor(() => s.client.count("syncMessages") > 0);
    const requestOf = async () => (await s.api("GET", `/instances/default/phone-sync-requests/${str(started.json?.id)}`, undefined)).json;
    assert.equal((await requestOf()).status, "running");

    const out = await s.api("POST", "/instances/default/logout", {});
    assert.equal(out.status, 200, out.body);
    await waitFor(async () => str((await requestOf()).status) !== "running");
    const request = await requestOf();
    assert.equal(request.status, "error", JSON.stringify(request));
    assert.match(str(request.reason), /đã dừng giữa chừng/);
    const run = (await s.api("GET", `/instances/default/sync-runs/${str(request.run_id)}`, undefined)).json;
    assert.equal(run.status, "stopped", JSON.stringify(run));
    assert.equal(s.client.count("syncMessages"), 1, "the phone was asked once and never again");
    const check = DatabaseAdapter.openDatabase(path.join(DATA_DIR, "zano-relay.db"));
    try {
      assert.equal((check.prepare("SELECT COUNT(*) AS n FROM listener_leases").get() as { n: number }).n, 0, "the pull released the listener");
    } finally {
      check.close();
    }
  } finally {
    await s.server.close();
  }
});

test("Đăng xuất while this page is still logging in to Zalo for a phone pull or 'Đồng bộ ngay': neither runs once the login ends", async () => {
  let connected!: () => void;
  const s = await start({ connectGate: new Promise<void>((r) => { connected = r; }) });
  try {
    const db = DatabaseAdapter.openDatabase(path.join(DATA_DIR, "zano-relay.db"));
    try {
      new SaveAccountUseCase(db).ensureAccount(s.client.ownId);
      db.exec("DELETE FROM listener_leases; UPDATE phone_sync_requests SET status = 'cancelled' WHERE status IN ('queued', 'running'); UPDATE sync_runs SET status = 'error' WHERE status = 'running'");
    } finally {
      db.close();
    }
    const started = await s.api("POST", "/instances/default/phone-sync-requests", { since: "7d" });
    assert.equal(started.status, 202, started.body);
    // answered only once the client is there
    const syncNow = s.api("POST", "/instances/default/sync-runs", { scope: "contacts" });
    await new Promise((r) => setTimeout(r, 50));
    const out = await s.api("POST", "/instances/default/logout", {});
    assert.equal(out.status, 200, out.body);
    connected();

    const refused = await syncNow;
    assert.equal(refused.status, 409, refused.body);
    assert.equal(refused.json?.error?.message, "Đã đăng xuất trong lúc kết nối Zalo: không đồng bộ.");
    let request: Json = {};
    for (let i = 0; i < 300; i++) {
      request = (await s.api("GET", `/instances/default/phone-sync-requests/${str(started.json?.id)}`, undefined)).json;
      if (str(request.status) !== "running") break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(request.status, "error", JSON.stringify(request));
    assert.equal(request.reason, "Đã đăng xuất trong lúc kết nối Zalo: không kéo lịch sử từ điện thoại.");
    assert.equal(s.client.count("syncMessages"), 0, "the phone was never asked");
    assert.equal(s.client.count("getAllFriends"), 0, "nothing was synced");
  } finally {
    connected();
    await s.server.close();
  }
});

test("'Đồng bộ ngay' while the background listener pulls from the phone (or runs the periodic sync) says so plainly, never a bare pid", async () => {
  const s = await start();
  // a live process that is not this page stands in for the daemon
  const daemon = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const exited = new Promise<void>((resolve) => daemon.once("exit", () => resolve()));
  const pid = daemon.pid ?? 0;
  try {
    assert.equal((await s.api("GET", "/instances/default/sync", undefined)).status, 200);
    for (const [isPhone, expected] of [
      [true, /^Tiến trình nền \(listener\) đang kéo lịch sử từ điện thoại \(lần #(\d+)\); không chạy chồng\. Chờ nó xong rồi thử lại\.$/],
      [false, /^Tiến trình nền \(listener\) đang đồng bộ định kỳ \(lần #(\d+)\); không chạy chồng\. Chờ nó xong rồi thử lại\.$/],
    ] as const) {
      let runId = 0;
      const db = DatabaseAdapter.openDatabase(path.join(DATA_DIR, "zano-relay.db"));
      try {
        const account = new SaveAccountUseCase(db).ensureAccount(s.client.ownId);
        db.exec("DELETE FROM listener_leases; UPDATE phone_sync_requests SET status = 'cancelled' WHERE status IN ('queued', 'running'); UPDATE sync_runs SET status = 'error' WHERE status = 'running'");
        const leases = new ListenerLeaseRepository(db);
        assert.equal(leases.acquire(account, leases.newHolder("daemon", pid)).acquired, true);
        runId = new SyncRunRepository(db).startRun(account, "sync", pid, isPhone, isPhone ? Date.now() - 30 * 86_400_000 : null);
      } finally {
        db.close();
      }
      const now = await s.api("POST", "/instances/default/sync-runs", { scope: "contacts" });
      assert.equal(now.status, 409, now.body);
      assert.equal(now.json?.error?.code, "busy");
      const message = str(now.json?.error?.message);
      assert.match(message, expected);
      assert.equal(Number(expected.exec(message)?.[1]), runId);
      assert.doesNotMatch(message, /pid/);
    }
  } finally {
    daemon.kill("SIGKILL");
    await exited;
    await s.server.close();
  }
});

test("no HTTP answer ever holds the full http.token (ADR-0007 §9); `agent-app snippet --transport http` prints it in the terminal", async () => {
  const s = await start();
  const bodies: string[] = [];
  try {
    for (const app of AGENT_APP_IDS) {
      for (const transport of ["stdio", "http"]) {
        bodies.push((await s.api("GET", `/agent-apps/${app}/snippet?instance=default&transport=${transport}`, undefined)).body);
        // the old copy route is gone, whatever a local process sends (it may set its own Host and Origin)
        const copy = await s.api("POST", `/agent-apps/${app}/snippet/copy`, { instance: "default", transport });
        assert.equal(copy.status, 404, `${app} ${transport}: ${copy.body}`);
        bodies.push(copy.body);
      }
    }
    for (const p of ["/agent-apps", "/instances", "/instances/default/status", "/instances/default/login", "/instances/default/sync", "/instances/default/ping-targets"]) {
      bodies.push((await s.api("GET", p, undefined)).body);
    }
  } finally {
    await s.server.close();
  }
  assert.ok(bodies.length > 40);
  for (const body of bodies) assert.ok(!body.includes(HTTP_TOKEN), `a body holds the full token: ${body.slice(0, 200)}`);

  // the terminal command is the one place the full snippet comes out (stdout, for the owner)
  const out: string[] = [];
  const deps: CliDeps = {
    connect: async () => new FakeZaloClient(), loginQr: async () => new FakeZaloClient(), out: (t) => out.push(t),
    onSignal: () => () => {}, exit: () => {}, launchdJobState: async () => null, launchdKickstart: async () => null,
  };
  await CliModule.buildProgram(deps).exitOverride().parseAsync(["node", "zano-relay", "agent-app", "snippet", "cursor", "--transport", "http"]);
  assert.match(out.at(-1) ?? "", new RegExp(`"Authorization": "Bearer ${HTTP_TOKEN}"`));
  await CliModule.buildProgram(deps).exitOverride().parseAsync(["node", "zano-relay", "agent-app", "snippet", "claude_code"]);
  assert.equal(out.at(-1), "claude mcp add --scope user zano-relay -- npx -y github:vinhmdev/zano-relay --instance default mcp");
  assert.doesNotMatch(out.at(-1) ?? "", new RegExp(HTTP_TOKEN), "stdio needs no token");
  await assert.rejects(CliModule.buildProgram(deps).exitOverride().parseAsync(["node", "zano-relay", "agent-app", "snippet", "orca"]),
    (err: unknown) => err instanceof Error && /Chọn bot Orca.*--bot/.test(err.message) && CliModule.exitCodeFor(err) === 78);
  await assert.rejects(CliModule.buildProgram(deps).exitOverride().parseAsync(["node", "zano-relay", "agent-app", "snippet", "nope"]),
    (err: unknown) => err instanceof Error && /Không biết ứng dụng "nope"/.test(err.message) && CliModule.exitCodeFor(err) === 78);
});

test("a malformed percent-escape in the path is 400, not 500", async () => {
  const s = await start();
  try {
    for (const p of ["/instances/%E0%A4%A/status", "/instances/default/sync-runs/%ZZ"]) {
      const r = await s.api("GET", p, undefined);
      assert.equal(r.status, 400, p);
      assert.equal(r.json.error?.code, "invalid_request");
    }
  } finally {
    await s.server.close();
  }
});

test("an instance that fails to open is tried again on the next request (a fixed config opens without restarting web)", async () => {
  const deps: CliDeps = {
    connect: async () => new FakeZaloClient(), loginQr: async () => new FakeZaloClient(), out: () => {}, onSignal: () => () => {}, exit: () => {},
    launchdJobState: async () => null, isPortFree: async () => true,
  };
  await CliModule.buildProgram(deps).exitOverride().parseAsync(["node", "zano-relay", "instance", "create", "work"]);
  const file = path.join(home, ".config", "zano-relay", "instances", "work", "config.yaml");
  const good = fs.readFileSync(file, "utf8");
  writeConfig(file, `${good}\nnope: 1\n`);
  const s = await start();
  try {
    const broken = await s.api("GET", "/instances/work/status", undefined);
    assert.equal(broken.status, 422);
    assert.equal(broken.json.error?.code, "instance_unavailable");
    writeConfig(file, good);
    assert.equal((await s.api("GET", "/instances/work/status", undefined)).status, 200);
  } finally {
    await s.server.close();
  }
});

test("HTTP phone-sync-requests normalizes legacy v0.1.1 early-stopped rows to error while keeping partition-error-only rows done", async () => {
  const s = await start();
  try {
    assert.equal((await s.api("GET", "/instances/default/sync", undefined)).status, 200);
    let legacyId = 0;
    let partitionOnlyId = 0;
    const db = DatabaseAdapter.openDatabase(path.join(DATA_DIR, "zano-relay.db"));
    try {
      const accountId = new SaveAccountUseCase(db).ensureAccount(s.client.ownId);
      const now = Date.now();
      const ins = db.prepare(`INSERT INTO phone_sync_requests (account_id, since_ms, status, run_by, requested_at, started_at, finished_at, result_json, reason)
        VALUES (?, 0, 'done', 'daemon', ?, ?, ?, ?, NULL) RETURNING id`);
      legacyId = Number((ins.get(accountId, now - 10_000, now - 9_000, now - 8_000, JSON.stringify({
        phone_conversations: 12,
        errors: ["phone_sync: cannot store REAL value in INTEGER column messages.ttl"],
      })) as { id: number }).id);
      partitionOnlyId = Number((ins.get(accountId, now - 5_000, now - 4_000, now - 3_000, JSON.stringify({
        phone_conversations: 50,
        errors: ["phone sync partition p1: code 500"],
      })) as { id: number }).id);
    } finally {
      db.close();
    }

    const legacyRes = await s.api("GET", `/instances/default/phone-sync-requests/${legacyId}`, undefined);
    assert.equal(legacyRes.status, 200);
    assert.equal(legacyRes.json?.status, "error");
    assert.match(str(legacyRes.json?.reason), /cannot store REAL value in INTEGER column messages\.ttl.*đã lưu 12 hội thoại/);

    const partRes = await s.api("GET", `/instances/default/phone-sync-requests/${partitionOnlyId}`, undefined);
    assert.equal(partRes.status, 200);
    assert.equal(partRes.json?.status, "error");
    assert.match(str(partRes.json?.reason), /1 phần lịch sử.*đã lưu 50 hội thoại/);

    const listRes = await s.api("GET", "/instances/default/phone-sync-requests", undefined);
    assert.equal(listRes.status, 200);
    const recent = listRes.json?.recent_requests as unknown as Array<{ id: number; status: string; reason: string | null }>;
    const foundLegacy = recent.find((r) => r.id === legacyId);
    assert.ok(foundLegacy, "legacy stopped row appears in recent_requests");
    assert.equal(foundLegacy?.status, "error");
    const foundPartition = recent.find((r) => r.id === partitionOnlyId);
    assert.ok(foundPartition, "legacy partition-failed row normalizes to error and appears in recent_requests");
    assert.equal(foundPartition?.status, "error");
  } finally {
    await s.server.close();
  }
});
