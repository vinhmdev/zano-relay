import { spawn, spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CliModule } from "../../../src/bootstrap/cli_module.ts";
import { DatabaseAdapter } from "../../../src/core/database/database_adapter.ts";
import { PrivateFileAdapter } from "../../../src/core/filesystem/private_file_adapter.ts";
import { LoggerAdapter } from "../../../src/core/logging/logger_adapter.ts";
import { InvalidArgumentError } from "commander";
import { CliContextAdapter, type CliDeps } from "../../../src/shared/cli/cli_context_adapter.ts";
import { DataPathConfig } from "../../../src/shared/config/data_path_config.ts";
import { SaveAccountUseCase } from "../../../src/domains/identity/account/index.ts";
import { ConnectSessionUseCase, LoginUnavailableError, SessionExpiredError } from "../../../src/domains/identity/session/index.ts";
import { SessionFileRepository } from "../../../src/domains/identity/session/adapters/session_file_repository.ts";
import { EXIT_LISTEN_BLOCKED } from "../../../src/domains/sync/listener/index.ts";
import { ListenerLeaseRepository } from "../../../src/domains/sync/listener_leases/index.ts";
import { ServePhoneSyncRequestsUseCase } from "../../../src/domains/sync/phone_sync_requests/index.ts";
import { SyncRunRepository } from "../../../src/domains/sync/sync_runs/index.ts";
import { SyncStateRepository } from "../../../src/domains/sync/sync_state/index.ts";
import { FRIEND_A, MSG, reaction, T0, undo } from "../../fixtures/zalo_payload_fixture.ts";
import { tempDir } from "../../support/database_fixture.ts";
import { seedArchive } from "../../support/mcp_fixture.ts";
import { isolatedHome, writeConfig as writeConfigAt } from "../../support/home_fixture.ts";
import { launchdJob } from "../../support/launchd_fixture.ts";
import { startWebhookServer } from "../../support/webhook_server_fixture.ts";
import { FakeZaloClient } from "../../support/zalo_client_fake.ts";

const { buildProgram, defaultDeps } = CliModule;
const { openDatabase } = DatabaseAdapter;
const { fileMode, writePrivateFile } = PrivateFileAdapter;
const { silentLogger } = LoggerAdapter;
const { pathsFor } = DataPathConfig;
const { saveSession } = SessionFileRepository;

isolatedHome();

const tick = () => new Promise<void>((r) => setImmediate(r));

function harness() {
  const client = new FakeZaloClient();
  const out: string[] = [];
  const exits: number[] = [];
  let signal: ((sig: string) => void) | null = null;
  const logins = { n: 0 };
  const deps: CliDeps = {
    connect: async (paths) => {
      if (!fs.existsSync(paths.sessionFile)) throw new Error("no session");
      logins.n++;
      return client;
    },
    loginQr: async (paths) => {
      writePrivateFile(paths.qrFile, Buffer.from("png"));
      saveSession(paths.sessionFile, { imei: "IMEI-SECRET", userAgent: "UA", cookie: [{ key: "zpw_sek", value: "COOKIE-SECRET" }], fake: true });
      return client;
    },
    out: (t) => out.push(t),
    onSignal: (h) => {
      signal = h;
      return () => { signal = null; };
    },
    exit: (code) => { exits.push(code); },
    sleep: async () => {},
  };
  const run = (dir: string, ...args: string[]) => buildProgram(deps).exitOverride().parseAsync(["node", "zano-relay", "--data-dir", dir, ...args]);
  return { client, out, exits, run, deps, logins, fireSignal: () => signal?.("SIGTERM") };
}

test("login → sync → listen → stats → export → search, all files private", async () => {
  const { dir, cleanup } = tempDir();
  const data = path.join(dir, "data");
  try {
    const h = harness();
    await h.run(data, "login");
    assert.match(h.out.join("\n"), /Đăng nhập thành công/);
    assert.equal(fileMode(path.join(data, "session.json")), "0600");
    assert.equal(fileMode(path.join(data, "qr.png")), "0600");
    assert.equal(fileMode(data), "0700");
    await h.run(data, "login");
    assert.match(h.out.at(-1) ?? "", /Đã có phiên/);

    await h.run(data, "sync", "--phone-sync", "--since", "30d");
    assert.match(h.out.join("\n"), /Đồng bộ xong/);
    assert.equal(fileMode(path.join(data, "zano-relay.db")), "0600");
    // refreshed session re-saved, still private, still no secret in output
    assert.equal(fileMode(path.join(data, "session.json")), "0600");

    const listening = h.run(data, "listen");
    await tick(); await tick();
    h.client.listener.fire("message", MSG.text());
    h.client.listener.fire("reaction", reaction("9100000000001", ["8000000000001"]));
    h.fireSignal();
    await listening;
    assert.match(h.out.at(-1) ?? "", /Listener dừng \(signal\)\. Tin mới 1, cảm xúc 1/);
    assert.deepEqual(h.exits, [0], "listen ends the process explicitly after closing the db (review #6)");

    h.out.length = 0;
    await h.run(data, "stats", "--json");
    const stats = JSON.parse(h.out.join("")) as { counts: Record<string, number>; lastRuns: Array<{ command: string }> };
    assert.equal(stats.counts.messages, 6 + 3 + 1);
    assert.deepEqual(stats.lastRuns.map((r) => r.command), ["listen", "sync"]);

    h.out.length = 0;
    await h.run(data, "export", "--conversation", FRIEND_A, "--format", "json");
    const exp = JSON.parse(h.out.join("")) as { count: number; messages: Array<{ text: string; reactions: Array<{ icon: string }> }> };
    assert.equal(exp.count, 1);
    assert.equal(exp.messages[0]?.reactions[0]?.icon, "/-heart");

    const csvFile = path.join(dir, "out.csv");
    await h.run(data, "export", "-c", FRIEND_A, "-f", "csv", "-o", csvFile);
    assert.equal(fileMode(csvFile), "0600");
    assert.match(fs.readFileSync(csvFile, "utf8").split("\n")[0] ?? "", /^\uFEFFid,msg_id,sent_at/);

    h.out.length = 0;
    await h.run(data, "export", "-c", FRIEND_A, "-f", "md", "--from", "2026-12-01T00:00:00Z", "--to", "2026-12-02T00:00:00Z");
    assert.match(h.out.join("\n"), /^# Nguyễn Văn Đạt$/m);
    assert.match(h.out.join("\n"), /\*\*Nguyễn Văn Đạt\*\* · 2026-12-01T01:00:00\.000Z/);

    h.out.length = 0;
    await h.run(data, "search", "troi", "dep");
    assert.equal(h.out.length, 1);
    assert.match(h.out[0] ?? "", /trời đẹp/);

    h.out.length = 0;
    await h.run(data, "db:status");
    assert.match(h.out[0] ?? "", /^0001_init {2}applied/);

    for (const f of fs.readdirSync(data)) {
      if (fs.statSync(path.join(data, f)).isFile()) assert.equal(fileMode(path.join(data, f)), "0600", f);
    }
    const everything = h.out.join("\n");
    assert.ok(!/COOKIE-SECRET|IMEI-SECRET|SECRET-COOKIE/.test(everything));
  } finally {
    cleanup();
  }
});

test("sync --phone-sync --since: no day cap, `all` asks from epoch 0, bad values and --since alone are refused before any Zalo call (ADR-0009)", async () => {
  const { dir, cleanup } = tempDir();
  const data = path.join(dir, "data");
  try {
    const h = harness();
    await h.run(data, "login");
    await h.run(data, "sync", "--no-group-history", "--phone-sync", "--since", "all");
    await h.run(data, "sync", "--no-group-history", "--phone-sync", "--since", "400d");
    await h.run(data, "sync", "--no-group-history", "--phone-sync");
    const froms = h.client.calls.filter((c) => c.method === "syncMessages").map((c) => Number(c.args[0]));
    assert.equal(froms[0], 0, "all = from the beginning");
    assert.ok(Math.abs((Date.now() - (froms[1] ?? 0)) - 400 * 86_400_000) < 60_000, "400 days back, past the old 30-day picker");
    assert.ok(Math.abs((Date.now() - (froms[2] ?? 0)) - 14 * 86_400_000) < 60_000, "the default stays 14 days");
    // re-running all history stores nothing twice (one row per msg_id)
    const db = openDatabase(path.join(data, "zano-relay.db"));
    try {
      assert.equal((db.prepare("SELECT COUNT(*) AS n FROM messages WHERE source = 'phone_sync'").get() as { n: number }).n, 3);
    } finally {
      db.close();
    }

    // a bad value is a commander argument error (commander prints it and exits 1 before the action runs)
    for (const [bad, why] of [["2099-01-01", /tương lai/], ["30 ngày", /không hợp lệ/], ["30000d", /dùng all/]] as const) {
      assert.throws(() => CliContextAdapter.sinceArg(bad), (err: Error) => err instanceof InvalidArgumentError && why.test(err.message), bad);
    }
    const before = h.client.calls.length;
    await assert.rejects(h.run(data, "sync", "--since", "all"), /--since chỉ dùng cùng --phone-sync/);
    assert.equal(h.client.calls.length, before, "no Zalo call for a refused range");

    const help = (buildProgram(defaultDeps).commands.find((c) => c.name() === "sync")?.helpInformation() ?? "").replace(/\s+/g, " ");
    assert.match(help, /--since <14d\|90d\|2026-01-01\|all>/);
    assert.match(help, /không giới hạn số ngày/);
    assert.match(help, /all = mọi tin điện thoại còn giữ/);
  } finally {
    cleanup();
  }
});

test("commands needing Zalo fail clearly without a session", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const h = harness();
    await assert.rejects(() => h.run(path.join(dir, "d"), "sync"), /no session/);
  } finally {
    cleanup();
  }
});

test("export -o into an existing 0755 directory leaves the directory alone (review #5 / QA D1)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const h = harness();
    const data = path.join(dir, "data");
    await h.run(data, "login");
    await h.run(data, "sync");
    const shared = path.join(dir, "Desktop");
    fs.mkdirSync(shared);
    fs.chmodSync(shared, 0o755);
    const out = path.join(shared, "chat.md");
    await h.run(data, "export", "-c", FRIEND_A, "-f", "md", "-o", out);
    assert.equal(fileMode(shared), "0755");
    assert.equal(fileMode(out), "0600");
    // a directory the export creates is private, its existing parent is not touched
    const nested = path.join(shared, "new", "deeper", "chat.json");
    await h.run(data, "export", "-c", FRIEND_A, "-o", nested);
    assert.equal(fileMode(shared), "0755");
    assert.equal(fileMode(path.join(shared, "new")), "0700");
    assert.equal(fileMode(path.join(shared, "new", "deeper")), "0700");
  } finally {
    cleanup();
  }
});

test("export rejects --from at or after --to (QA D4)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const h = harness();
    const data = path.join(dir, "data");
    await h.run(data, "login");
    await assert.rejects(() => h.run(data, "export", "-c", FRIEND_A, "--from", "2026-12-02", "--to", "2026-12-01"), /--from .* phải trước --to/);
    // an invalid date is a commander argument error: the real binary prints it and exits 1
    const cli = path.resolve(import.meta.dirname, "../../../src/cli.ts");
    const r = spawnSync(process.execPath, [cli, "--data-dir", data, "export", "-c", FRIEND_A, "--from", "2026-13-45"], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /không hợp lệ: "2026-13-45"/);
  } finally {
    cleanup();
  }
});

test("a corrupt session file is a SessionExpiredError (exit 2), never echoed (QA D3)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const data = path.join(dir, "data");
    fs.mkdirSync(data, { mode: 0o700 });
    const paths = pathsFor(data);
    fs.writeFileSync(paths.sessionFile, '{"imei":"IMEI-SECRET","cookie":[{"value":"COOKIE-SECRET"', { mode: 0o600 });
    await assert.rejects(() => defaultDeps.connect(paths, silentLogger), (err: Error) => err instanceof SessionExpiredError && /login --force/.test(err.message));
    fs.writeFileSync(paths.sessionFile, '{"imei":"IMEI-SECRET"}', { mode: 0o600 });
    await assert.rejects(() => defaultDeps.connect(paths, silentLogger), SessionExpiredError);
    // the real binary: exit code 2, no secret on stderr
    const cli = path.resolve(import.meta.dirname, "../../../src/cli.ts");
    const r = spawnSync(process.execPath, [cli, "--data-dir", data, "sync"], { encoding: "utf8" });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /login --force/);
    assert.ok(!/SECRET/.test(r.stderr + r.stdout));
  } finally {
    cleanup();
  }
});

test("an existing data dir with loose permissions is warned about, not chmod-ed (QA D1)", () => {
  const { dir, cleanup } = tempDir();
  try {
    const data = path.join(dir, "data");
    fs.mkdirSync(data);
    fs.chmodSync(data, 0o755);
    const cli = path.resolve(import.meta.dirname, "../../../src/cli.ts");
    const r = spawnSync(process.execPath, [cli, "--data-dir", data, "db:status"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /chmod 700/);
    assert.equal(fileMode(data), "0755");
    assert.equal(fileMode(path.join(data, "zano-relay.db")), "0600");
  } finally {
    cleanup();
  }
});

test("listen exits 4 while a live `sync --phone-sync` run holds the web listener (round 2 #4)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const h = harness();
    const data = path.join(dir, "data");
    await h.run(data, "login");
    const db = openDatabase(pathsFor(data).dbFile);
    const acc = new SaveAccountUseCase(db).ensureAccount(h.client.ownId);
    const runId = new SyncRunRepository(db).startRun(acc, "sync", process.pid, true); // this process is alive
    db.close();
    await h.run(data, "listen");
    assert.deepEqual(h.exits, [EXIT_LISTEN_BLOCKED]);
    assert.equal(EXIT_LISTEN_BLOCKED, 4);
    assert.equal(h.client.listener.started, 0);
    // once that run has finished, listen starts normally
    const db2 = openDatabase(pathsFor(data).dbFile);
    new SyncRunRepository(db2).finishRun(runId, "done", {});
    db2.close();
    const listening = h.run(data, "listen");
    await tick(); await tick();
    h.fireSignal();
    await listening;
    assert.deepEqual(h.exits, [4, 0]);
  } finally {
    cleanup();
  }
});

test("CLI sync paces on the shared SQLite pacer zalo:<uid> with a 1500 ms floor (review important 5)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const h = harness();
    const data = path.join(dir, "data");
    await h.run(data, "login");
    // below the floor is a commander argument error: the real binary prints it and exits 1, before any login
    const cli = path.resolve(import.meta.dirname, "../../../src/cli.ts");
    const r = spawnSync(process.execPath, [cli, "--data-dir", data, "sync", "--delay-ms", "250"], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /delay-ms phải là số nguyên ≥ 1500/);
    const before = Date.now();
    await h.run(data, "sync", "--delay-ms", "2000");
    const db = openDatabase(pathsFor(data).dbFile);
    try {
      const slot = db.prepare("SELECT next_slot_at FROM pacing_slots WHERE scope = ?").get(`zalo:${h.client.ownId}`) as { next_slot_at: number } | undefined;
      assert.ok(slot, "the CLI reserved slots in the same table the daemon and MCP use");
      const calls = h.client.calls.length;
      // every Zalo call took a slot 2000 ms after the previous one
      assert.ok(slot.next_slot_at >= before + (calls - 1) * 2000, `${slot.next_slot_at - before} ms for ${calls} calls`);
    } finally {
      db.close();
    }
  } finally {
    cleanup();
  }
});

test("listen and daemon see a live listener lease before logging in (QA D2); daemon --launchd turns config/session errors into a logged exit 0 (QA D1)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const h = harness();
    const data = path.join(dir, "data");
    await h.run(data, "login");
    const db = openDatabase(pathsFor(data).dbFile);
    const acc = new SaveAccountUseCase(db).ensureAccount(h.client.ownId);
    const leases = new ListenerLeaseRepository(db);
    assert.equal(leases.acquire(acc, leases.newHolder("daemon")).acquired, true); // this process: alive
    const loginsBefore = h.logins.n;
    await h.run(data, "listen");
    await h.run(data, "daemon");
    assert.deepEqual(h.exits, [EXIT_LISTEN_BLOCKED, EXIT_LISTEN_BLOCKED]);
    assert.equal(h.logins.n, loginsBefore, "no Zalo login while the lease is held");
    db.close();

    // a missing http.token: without --launchd it throws (main → exit 78); with it, logged + exit 0
    const cfg = path.join(dir, "bad.yaml");
    writePrivateFile(cfg, Buffer.from("http:\n  enabled: true\n"));
    await assert.rejects(() => h.run(data, "--config", cfg, "daemon"), (err: unknown) => CliModule.exitCodeFor(err) === 78);
    await h.run(data, "--config", cfg, "daemon", "--launchd");
    assert.equal(h.exits.at(-1), 0);
    // an invalid config file and a missing session map the same way
    writePrivateFile(cfg, Buffer.from("nope: 1\n"));
    await assert.rejects(() => h.run(data, "--config", cfg, "daemon"), (err: unknown) => CliModule.exitCodeFor(err) === 78);
    await h.run(data, "--config", cfg, "daemon", "--launchd");
    assert.equal(h.exits.at(-1), 0);
    assert.equal(CliModule.exitCodeFor(new SessionExpiredError("x")), 2);
    // Zalo unreachable at login: exit 1, which launchd restarts after ThrottleInterval (review 4)
    assert.equal(CliModule.exitCodeFor(new LoginUnavailableError("x")), 1);
    assert.equal(CliModule.exitCodeFor(new Error("ECONNRESET")), 1);
    assert.equal(h.logins.n, loginsBefore);
  } finally {
    cleanup();
  }
});

test("daemon --launchd that cannot heal names the config page as the fix (with --instance for a named one), never make or kickstart (ADR-0008, QA 861c61f)", async () => {
  const { dir, cleanup } = tempDir();
  const write = process.stderr.write.bind(process.stderr);
  let stderr = "";
  process.stderr.write = ((chunk: string | Uint8Array) => { stderr += String(chunk); return true; });
  try {
    const h = harness();
    const data = path.join(dir, "data");
    // the saved session Zalo refused: a QR login on the page fixes it and reinstalls the job by itself
    h.deps.connect = () => Promise.reject(new SessionExpiredError("Zalo từ chối phiên đã lưu."));
    await h.run(data, "daemon", "--launchd");
    assert.equal(h.exits.at(-1), 0);
    assert.match(stderr, /Đăng nhập lại bằng mã QR trên trang cấu hình \(npx github:vinhmdev\/zano-relay web\): nghe tin nền tự bật lại/);
    assert.doesNotMatch(stderr, /make daemon-install|kickstart/);

    // a named instance with a broken config: fix it, then Bật lại on that instance's page
    stderr = "";
    const cfg = path.join(dir, "bad.yaml");
    writePrivateFile(cfg, Buffer.from("nope: 1\n"));
    await h.run(data, "--instance", "qa1", "--config", cfg, "daemon", "--launchd");
    assert.equal(h.exits.at(-1), 0);
    assert.match(stderr, /Sửa cấu hình rồi mở trang cấu hình \(npx github:vinhmdev\/zano-relay --instance qa1 web\) và bấm Bật lại/);
    assert.doesNotMatch(stderr, /make daemon-install|kickstart/);
  } finally {
    process.stderr.write = write;
    cleanup();
  }
});

test("Zalo unreachable at login: daemon fails at once with exit 1; daemon --launchd first waits out the backoff (review round 2, 1)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const h = harness();
    const data = path.join(dir, "data");
    const waits: number[] = [];
    h.deps.connect = () => Promise.reject(new LoginUnavailableError("Không kết nối được tới Zalo để đăng nhập"));
    h.deps.sleep = (ms: number) => { waits.push(ms); return Promise.resolve(); };
    await assert.rejects(() => h.run(data, "daemon"), (err: unknown) => CliModule.exitCodeFor(err) === 1);
    assert.deepEqual(waits, [], "an interactive run does not wait");
    await assert.rejects(() => h.run(data, "daemon", "--launchd"), (err: unknown) => CliModule.exitCodeFor(err) === 1);
    assert.deepEqual(waits, [120_000], "the second run in a row waits 2 min before launchd starts it again");
    const db = openDatabase(pathsFor(data).dbFile);
    assert.equal((db.prepare("SELECT failures FROM login_unavailable_streak").get() as { failures: number }).failures, 2);
    db.close();
  } finally {
    cleanup();
  }
});

test("daemon --launchd waiting on a held lease exits within a second of SIGTERM (QA round 2, N1)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const h = harness();
    const data = path.join(dir, "data");
    await h.run(data, "login");
    const db = openDatabase(pathsFor(data).dbFile);
    const acc = new SaveAccountUseCase(db).ensureAccount(h.client.ownId);
    const leases = new ListenerLeaseRepository(db);
    assert.equal(leases.acquire(acc, leases.newHolder("listen")).acquired, true); // held by this (live) test process
    db.close();
    // the real binary, with the real 15 s poll: it must not sleep through the signal
    const cli = path.resolve(import.meta.dirname, "../../../src/cli.ts");
    const child = spawn(process.execPath, [cli, "--data-dir", data, "daemon", "--launchd"], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (c: Buffer) => { stderr += c.toString("utf8"); });
    const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
    for (let i = 0; i < 200 && !/Daemon chờ/.test(stderr); i++) await new Promise((r) => setTimeout(r, 25));
    assert.match(stderr, /Daemon chờ tới khi listener rảnh \(kiểm tra lại mỗi 15s\)/);
    const t0 = Date.now();
    child.kill("SIGTERM");
    const code = await exited;
    const took = Date.now() - t0;
    // ADR-0008: a signal under launchd exits 143, so KeepAlive starts the listener again after a kill
    assert.equal(code, 143);
    assert.ok(took < 1000, `exited ${took} ms after SIGTERM`);
    assert.doesNotMatch(stderr, /Listener đã rảnh/);
  } finally {
    cleanup();
  }
});

test("a fake-client run never leaves usable credentials, and the real binary refuses a fake session before loading zca-js (QA round 2, N4)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const h = harness();
    const data = path.join(dir, "data");
    const sessionFile = pathsFor(data).sessionFile;
    await h.run(data, "login");
    // the fake daemon runs and stops: PersistSessionUseCase has nothing to write for a fake client
    const running = h.run(data, "daemon");
    for (let i = 0; i < 10; i++) await tick();
    h.fireSignal();
    await running;
    assert.deepEqual(h.exits.at(-1), 0);
    const saved = JSON.parse(fs.readFileSync(sessionFile, "utf8")) as { fake?: boolean; imei: string };
    assert.equal(saved.fake, true, "the only session file is the fake login's, with its marker");
    assert.doesNotMatch(JSON.stringify(saved), /fake-imei|SECRET-COOKIE/);

    // the real binary, with zca-js made unloadable: a fake session must stop before zca-js is ever loaded
    const cli = path.resolve(import.meta.dirname, "../../../src/cli.ts");
    const noZca = "data:text/javascript,import{registerHooks}from'node:module';registerHooks({resolve(s,c,n){if(s==='zca-js')throw new Error('ZCA_JS_LOADED');return n(s,c)}})";
    const real = () => spawnSync(process.execPath, ["--import", noZca, cli, "--data-dir", data, "sync"], { encoding: "utf8" });
    let r = real();
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /do client Zalo giả tạo ra/);
    assert.doesNotMatch(r.stderr, /ZCA_JS_LOADED/);
    // a session written before the marker existed, with the fake client's dummy values, is refused the same way
    saveSession(sessionFile, { imei: "fake-imei-should-be-redacted", userAgent: "Mozilla/5.0 (fake)", cookie: [{ key: "zpw_sek", value: "SECRET-COOKIE" }] });
    r = real();
    assert.equal(r.status, 2, r.stderr);
    assert.doesNotMatch(r.stderr, /ZCA_JS_LOADED|SECRET-COOKIE/);
    // control: a real-looking session does go on to load zca-js (here it fails on the hook, before any network)
    saveSession(sessionFile, { imei: "3b1f0c2e-real", userAgent: "Mozilla/5.0 (Macintosh)", cookie: [] });
    r = real();
    assert.match(r.stderr, /ZCA_JS_LOADED/);
  } finally {
    cleanup();
  }
});

test("allowlist shows what each entry matches and only the CLI resets a name binding (review round 2, plausible 1)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const h = harness();
    const data = path.join(dir, "data");
    const cfg = path.join(dir, "send.yaml");
    writePrivateFile(cfg, Buffer.from('send:\n  allowlist: ["4001000000000000501", "group:Nhà"]\n'));
    await h.run(data, "login");
    const db = openDatabase(pathsFor(data).dbFile);
    const acc = new SaveAccountUseCase(db).ensureAccount(h.client.ownId);
    db.prepare("INSERT INTO allowlist_bindings (entry, account_id, thread_type, zalo_thread_id, bound_name, bound_at) VALUES ('group:Nhà', ?, 'group', '4001000000000000777', 'Nhà', 0)").run(acc);
    db.prepare("INSERT INTO allowlist_bindings (entry, account_id, thread_type, zalo_thread_id, bound_name, bound_at) VALUES ('Cũ', ?, 'user', '7001000000000000999', 'Cũ', 0)").run(acc);
    db.close();
    h.out.length = 0;
    await h.run(data, "--config", cfg, "allowlist");
    const shown = h.out.join("\n");
    assert.match(shown, /^4001000000000000501 {2}zalo_thread_id$/m);
    assert.match(shown, /^group:Nhà {2}→ group 4001000000000000777 \("Nhà"/m);
    assert.match(shown, /^Cũ {2}→ user 7001000000000000999 \(không còn trong config/m);
    h.out.length = 0;
    await h.run(data, "--config", cfg, "allowlist", "--reset", "group:Nhà");
    assert.deepEqual(h.out, ["Đã xoá 1 ràng buộc."]);
    await h.run(data, "--config", cfg, "allowlist", "--reset-all");
    assert.equal(h.out.at(-1), "Đã xoá 1 ràng buộc.");
  } finally {
    cleanup();
  }
});

test("config send [on|off] shows and flips the send switch in config.yaml (comments kept, 0600); a bad value is refused (ADR-0010)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const h = harness();
    const data = path.join(dir, "data");
    const cfg = path.join(dir, "send.yaml");
    writePrivateFile(cfg, Buffer.from("# của tôi\nsend:\n  enabled: false # tắt\n  dry_run: true\n"));
    await h.run(data, "--config", cfg, "config", "send");
    assert.match(h.out.join("\n"), /Gửi tin qua Zalo: TẮT \(send\.enabled trong .*send\.yaml\)/);
    assert.ok(h.out.join("\n").includes(`Đổi: npx github:vinhmdev/zano-relay --config '${cfg}' config send on`), "given by --config, so the hint keeps it");
    h.out.length = 0;
    await h.run(data, "--config", cfg, "config", "send", "on");
    const shown = h.out.join("\n");
    assert.match(shown, /Gửi tin qua Zalo: BẬT/);
    assert.match(shown, /dry_run đang bật/, "says why nothing is really sent yet");
    assert.match(shown, /Agent chỉ gửi thẳng vào hội thoại ở chế độ Cho phép; xem và đổi bằng .* policy list/, "points at the per-conversation modes");
    assert.match(shown, /Có hiệu lực ngay/);
    assert.equal(fs.readFileSync(cfg, "utf8"), "# của tôi\nsend:\n  enabled: true # tắt\n  dry_run: true\n");
    assert.equal(fileMode(cfg), "0600");
    h.out.length = 0;
    await h.run(data, "--config", cfg, "config", "send", "ON");
    assert.match(h.out[0] ?? "", /Không đổi gì: gửi tin qua Zalo vốn đã bật/);
    await h.run(data, "--config", cfg, "config", "send", "off");
    assert.match(fs.readFileSync(cfg, "utf8"), /enabled: false # tắt/);
    const bad = spawnSync(process.execPath, [path.resolve(import.meta.dirname, "../../../src/cli.ts"), "--data-dir", data, "--config", cfg, "config", "send", "yes"], { encoding: "utf8" });
    assert.equal(bad.status, 1, bad.stderr);
    assert.match(bad.stderr, /chỉ nhận on hoặc off/);
    assert.match(fs.readFileSync(cfg, "utf8"), /enabled: false/);
  } finally {
    cleanup();
  }
});

test("policy: list, set, hide, defaults and history, like the Quyền gửi screen; the allowlist is imported once first (ADR-0007 §4, §6)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const h = harness();
    const data = path.join(dir, "data");
    const cfg = path.join(dir, "send.yaml");
    writePrivateFile(cfg, Buffer.from('send:\n  allowlist: ["Nguyễn Văn Đạt"]\n'));
    await h.run(data, "--config", cfg, "login");
    const db = openDatabase(pathsFor(data).dbFile);
    await seedArchive(db);
    db.close();
    const run = async (...args: string[]): Promise<string> => {
      h.out.length = 0;
      await h.run(data, "--config", cfg, "policy", ...args);
      return h.out.join("\n");
    };
    const list = await run("list");
    assert.match(list, /^Mặc định: 1-1 draft_only, nhóm draft_only với mention_only$/m);
    assert.match(list, /\tuser\tNguyễn Văn Đạt\tauto_send \(Cho phép\)$/m, "imported from the allowlist");
    assert.match(list, /\tuser\tTrần Thị Bích\tdraft_only \(Chỉ nháp, mặc định\)$/m);
    assert.match(list, /\tgroup\tGia đình 🏡\tdraft_only \(Chỉ nháp, mặc định\), mention_only \(Chỉ khi được tag, mặc định\)$/m);

    assert.match(await run("set", "Trần Thị Bích", "blocked"), /^Đã đổi\. .*\tTrần Thị Bích\tblocked \(Chặn\)\nCó hiệu lực ngay với mọi agent đang chạy\.$/);
    assert.match(await run("set", "Trần Thị Bích", "blocked"), /^Không đổi gì\./);
    assert.match(await run("set", "Gia đình 🏡", "default", "--trigger", "needs_answer"), /\tGia đình 🏡\tdraft_only \(Chỉ nháp, mặc định\), needs_answer \(Khi cần trả lời\)$/m);
    await assert.rejects(run("set", "Trần Thị Bích", "auto_send", "--trigger", "needs_answer"), /1-1 không có điều kiện nhóm/);
    const bad = spawnSync(process.execPath, [path.resolve(import.meta.dirname, "../../../src/cli.ts"), "--data-dir", data, "--config", cfg, "policy", "set", "Trần Thị Bích", "sometimes"], { encoding: "utf8" });
    assert.equal(bad.status, 1, bad.stderr);
    assert.match(bad.stderr, /chỉ nhận auto_send, draft_only, blocked hoặc default/);
    await assert.rejects(run("set", "Không Ai Cả", "blocked"), /không tìm thấy hội thoại/);
    assert.match(await run("hide", "Gia đình 🏡"), /ẩn khỏi agent/);
    const hidden = await run("list", "--hidden");
    assert.deepEqual(hidden.split("\n").slice(1).map((l) => l.split("\t")[2]), ["Gia đình 🏡"]);
    assert.doesNotMatch(await run("unhide", "Gia đình 🏡"), /ẩn khỏi agent/);
    const json = JSON.parse(await run("list", "--mode", "blocked", "--json")) as Array<{ name: string; mode: string }>;
    assert.deepEqual(json.map((r) => [r.name, r.mode]), [["Trần Thị Bích", "blocked"]]);

    assert.match(await run("defaults"), /^Mặc định: 1-1 draft_only, nhóm draft_only với mention_only\.$/);
    assert.match(await run("defaults", "--user", "auto_send"), /^Mặc định: 1-1 auto_send, nhóm draft_only với mention_only\. Có hiệu lực ngay\.$/);
    const history = (await run("history", "--limit", "3")).split("\n");
    assert.equal(history.length, 3);
    assert.match(history[0] ?? "", /\tcli\tsend_policy_defaults\t\t.*"default_user_mode":"draft_only".* → .*"default_user_mode":"auto_send"/);
    assert.match(history[1] ?? "", /\tcli\tconversation_policy\tGia đình 🏡\t/);
  } finally {
    cleanup();
  }
});

test("recalled messages are 'undone' everywhere: search --exclude-undone (old --exclude-deleted still works), export field is_undone (review important 7)", async () => {
  const { dir, cleanup } = tempDir();
  const data = path.join(dir, "data");
  try {
    const h = harness();
    await h.run(data, "login");
    const listening = h.run(data, "listen");
    await tick(); await tick();
    h.client.listener.fire("message", MSG.text());
    h.client.listener.fire("undo", undo("9200000000009", "8000000000001", MSG.text().data.cliMsgId));
    h.fireSignal();
    await listening;
    for (const args of [[], ["--exclude-undone"], ["--exclude-deleted"]]) {
      h.out.length = 0;
      await h.run(data, "search", ...args, "troi", "dep");
      assert.match(h.out.join("\n"), args.length ? /^Không có kết quả\.$/ : /trời đẹp.*|\(đã thu hồi\)/, args.join(" ") || "default");
      if (!args.length) assert.match(h.out[0] ?? "", /\(đã thu hồi\)/);
    }
    h.out.length = 0;
    await h.run(data, "export", "-c", FRIEND_A, "-f", "json");
    const exp = JSON.parse(h.out.join("")) as { messages: Array<Record<string, unknown>> };
    assert.equal(exp.messages[0]?.is_undone, true);
    assert.equal("is_deleted" in (exp.messages[0] ?? {}), false);
    h.out.length = 0;
    await h.run(data, "export", "-c", FRIEND_A, "-f", "csv");
    assert.match(h.out.join("\n").split("\n")[0] ?? "", /,is_undone,/);
    const help = buildProgram(defaultDeps).commands.find((c) => c.name() === "search")?.helpInformation() ?? "";
    assert.match(help, /--exclude-undone/);
    assert.doesNotMatch(help, /--exclude-deleted/);
  } finally {
    cleanup();
  }
});

test("default data dir is per user: init-config writes it out absolute; an old ./data in the cwd gets a one-line hint (review important 4, revised)", async () => {
  const { dir, cleanup } = tempDir();
  const before = process.cwd();
  const stderr: string[] = [];
  const write = process.stderr.write.bind(process.stderr);
  try {
    const home = process.env.HOME ?? "";
    const perUser = path.join(home, ".local", "share", "zano-relay");
    const h = harness();
    const cfg = path.join(dir, "cfg", "config.yaml");
    await buildProgram({ ...defaultDeps, out: (t) => h.out.push(t) }).exitOverride().parseAsync(["node", "zano-relay", "--config", cfg, "init-config"]);
    assert.match(fs.readFileSync(cfg, "utf8"), new RegExp(`^data_dir: "${perUser}"$`, "m"));
    assert.match(h.out.join("\n"), new RegExp(`data_dir: ${perUser}`));
    const cfg2 = path.join(dir, "cfg2", "config.yaml");
    await buildProgram({ ...defaultDeps, out: () => {} }).exitOverride().parseAsync(["node", "zano-relay", "--config", cfg2, "--data-dir", "rel-data", "init-config"]);
    assert.match(fs.readFileSync(cfg2, "utf8"), new RegExp(`^data_dir: "${path.resolve("rel-data")}"$`, "m"), "relative --data-dir written absolute");

    // no setting anywhere: every command uses the per-user dir, whatever the cwd; an old ./data is pointed out
    process.chdir(dir);
    fs.mkdirSync(path.join(dir, "data"));
    process.stderr.write = (chunk: string | Uint8Array) => { stderr.push(String(chunk)); return true; };
    await buildProgram({ ...h.deps, out: (t) => h.out.push(t) }).exitOverride().parseAsync(["node", "zano-relay", "stats", "--json"]);
    process.stderr.write = write;
    assert.ok(fs.existsSync(path.join(perUser, "zano-relay.db")), "db created in the per-user dir");
    assert.equal((fs.statSync(perUser).mode & 0o777).toString(8), "700");
    assert.equal(fs.readdirSync(path.join(dir, "data")).length, 0, "./data untouched");
    const hints = stderr.join("").split("\n").filter((l) => l.includes("không còn ./data"));
    assert.equal(hints.length, 1);
    assert.ok(hints[0]?.includes(perUser));
  } finally {
    process.stderr.write = write;
    process.chdir(before);
    cleanup();
  }
});

test("daemon --launchd with a dead session and a non-default data_dir from ~/.config: session_lost is delivered before it exits 0, once per incident", async () => {
  const { dir, cleanup } = tempDir();
  const srv = await startWebhookServer();
  try {
    // the plist runs `node dist/cli.js daemon --launchd` with only HOME set: config from ~/.config, data dir from it
    const home = path.join(dir, "home");
    const dataDir = path.join(dir, "elsewhere", "zalo-data");
    writeConfigAt(path.join(home, ".config", "zano-relay", "config.yaml"), `data_dir: "${dataDir}"\nnotify:\n  webhook_url: "${srv.url}"\n`);
    const cli = path.resolve(import.meta.dirname, "../../../src/cli.ts");
    // async: the receiver lives in this process, so the test must not block while the child runs
    const runDaemon = () => new Promise<{ status: number | null; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [cli, "daemon", "--launchd"], { stdio: ["ignore", "ignore", "pipe"], env: { PATH: process.env.PATH ?? "", HOME: home } });
      let stderr = "";
      child.stderr.on("data", (c: Buffer) => { stderr += c.toString("utf8"); });
      child.on("exit", (status) => resolve({ status, stderr }));
    });
    const first = await runDaemon();
    assert.equal(first.status, 0, first.stderr);
    assert.equal(srv.received.length, 1, "delivered before the process exited");
    assert.equal(srv.received[0]?.body.event, "zalo.session_lost");
    assert.equal(srv.received[0]?.body.reason, "no_session");
    assert.match(first.stderr, /trang cấu hình \(npx github:vinhmdev\/zano-relay web\)/);
    assert.match(first.stderr, new RegExp(dataDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "the data dir came from config.yaml");
    assert.ok(fs.existsSync(path.join(dataDir, "zano-relay.db")));
    assert.doesNotMatch(first.stderr, /S3CRET|hooks\/automation/);
    // launchd starting it again with the same dead session: no second alert
    const second = await runDaemon();
    assert.equal(second.status, 0);
    assert.equal(srv.received.length, 1);
  } finally {
    await srv.close();
    cleanup();
  }
});

test("a bad notify.webhook_url is a config error (exit 78) that never prints the URL", () => {
  const { dir, cleanup } = tempDir();
  try {
    const cfg = path.join(dir, "bad.yaml");
    writeConfigAt(cfg, 'notify:\n  webhook_url: "http://hooks.example.com/hooks/whk_S3CRETzz"\n');
    const cli = path.resolve(import.meta.dirname, "../../../src/cli.ts");
    const r = spawnSync(process.execPath, [cli, "--config", cfg, "--data-dir", path.join(dir, "data"), "stats"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: dir } });
    assert.equal(r.status, 78);
    assert.match(r.stderr, /notify\.webhook_url — chỉ nhận https:\/\//, "the message reads whole after redaction (QA N2)");
    assert.doesNotMatch(r.stderr + r.stdout, /S3CRET|hooks\.example\.com\/hooks/);
  } finally {
    cleanup();
  }
});

test("listen runs the webhook too (it owns the listener); webhook status shows the outbox with the URL masked", async () => {
  const { dir, cleanup } = tempDir();
  const srv = await startWebhookServer();
  try {
    const h = harness();
    const data = path.join(dir, "data");
    const cfg = path.join(dir, "config.yaml");
    writeConfigAt(cfg, `notify:\n  webhook_url: "${srv.url}"\n`);
    await h.run(data, "--config", cfg, "login");
    const listening = h.run(data, "--config", cfg, "listen");
    for (let i = 0; i < 100 && h.client.listener.started === 0; i++) await tick();
    h.client.listener.fire("message", MSG.text());
    h.fireSignal();
    await listening;
    assert.equal(srv.received.length, 1, "the open batch went out when listen stopped");
    assert.equal(srv.received[0]?.body.event, "zalo.messages");

    h.out.length = 0;
    await h.run(data, "--config", cfg, "webhook", "status");
    const textOut = h.out.join("\n");
    assert.match(textOut, new RegExp(`Webhook: BẬT\\n  bật  Webhook trong config\\.yaml → http://127\\.0\\.0\\.1:${srv.port}/…cdef`));
    assert.match(textOut, /0 chờ gửi, 1 đã gửi, 0 bỏ/);
    h.out.length = 0;
    await h.run(data, "--config", cfg, "webhook", "status", "--json");
    const json = JSON.parse(h.out.join("\n")) as { url: string; deliveries: { delivered: number } };
    assert.equal(json.url, `http://127.0.0.1:${srv.port}/…cdef`);
    assert.equal(json.deliveries.delivered, 1);
    assert.doesNotMatch(textOut + JSON.stringify(json), /S3CRET|hooks\/automation/);
  } finally {
    await srv.close();
    cleanup();
  }
});

test("ping-targets: add, list, edit, off, test, delete; the URL is asked for, never an argument, and only printed masked; Orca needs --yes", async () => {
  const { dir, cleanup } = tempDir();
  const srv = await startWebhookServer();
  try {
    const h = harness();
    const cfg = path.join(dir, "config.yaml");
    writeConfigAt(cfg, "notify:\n  debounce_seconds: 5\n");
    const answers: string[] = [];
    h.deps.readSecret = () => Promise.resolve(answers.shift() ?? "");
    const run = async (...args: string[]): Promise<string> => {
      const from = h.out.length;
      await h.run(path.join(dir, "data"), "--config", cfg, "ping-targets", ...args);
      return h.out.slice(from).join("\n");
    };
    assert.equal(await run("list"), "Chưa có nơi nhận nào.");
    await assert.rejects(run("add", "--label", "Bot"), /Chưa có địa chỉ nhận/);
    const bad = spawnSync(process.execPath, [path.resolve(import.meta.dirname, "../../../src/cli.ts"), "ping-targets", "add", "--label", "Bot", "--events", "tin-moi,gi-do"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: dir } });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /chỉ nhận tin-moi, mat-phien/);
    answers.push(srv.url);
    assert.match(await run("add", "--kind", "orca", "--label", "Bot", "--events", "tin-moi"), /\[orca\] Bot → http:\/\/127\.0\.0\.1:\d+\/…cdef\n {4}báo: tin-moi;/);
    const [added] = JSON.parse(await run("list", "--json")) as Array<{ target_id: string; url_masked: string }>;
    assert.ok(added);
    await assert.rejects(run("test", added.target_id), /gửi thử sẽ chạy bot thật một lần.*--yes/);
    assert.equal(srv.received.length, 0);
    assert.match(await run("test", added.target_id, "--yes"), /Gửi thử được: HTTP 200/);
    assert.equal(srv.received[0]?.body.event, "zalo.test");
    await assert.rejects(run("edit", added.target_id), /Chưa nói đổi gì/);
    answers.push("https://n8n.example.com/webhook/S3CRET-wxyz");
    assert.match(await run("edit", added.target_id, "--kind", "n8n", "--label", "Luồng n8n", "--url"), /\[n8n\] Luồng n8n → https:\/\/n8n\.example\.com\/…wxyz/);
    assert.match(await run("off", added.target_id), /tắt {2}\[n8n\]/);
    assert.match(await run("on", added.target_id), /bật {2}\[n8n\]/);
    await run("delete", added.target_id);
    await assert.rejects(run("on", added.target_id), /Không có nơi nhận/);
    assert.doesNotMatch(h.out.join("\n"), /S3CRET|hooks\/automation/);
  } finally {
    await srv.close();
    cleanup();
  }
});

test("webhook status: a soft incident is not called a lost session and gives its own advice; a real loss still asks for login (QA F1)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const h = harness();
    const data = path.join(dir, "data");
    await h.run(data, "stats"); // creates and migrates the database, no Zalo
    const show = async (reason: string) => {
      const db = openDatabase(pathsFor(data).dbFile);
      db.prepare("UPDATE session_incidents SET resolved_at = 1 WHERE resolved_at IS NULL").run();
      db.prepare("INSERT INTO session_incidents (reason, opened_at) VALUES (?, ?)").run(reason, Date.now());
      db.close();
      h.out.length = 0;
      await h.run(data, "webhook", "status");
      const textOut = h.out.join("\n");
      h.out.length = 0;
      await h.run(data, "webhook", "status", "--json");
      const json = JSON.parse(h.out.join("\n")) as { session_incident: { reason: string; is_session_lost: boolean; advice: string } };
      return { textOut, json: json.session_incident };
    };

    const kicked = await show("listener_kicked");
    assert.doesNotMatch(kicked.textOut, /MẤT PHIÊN/);
    assert.match(kicked.textOut, /SỰ CỐ \(chưa mất phiên, daemon tự thử lại\) từ .* \(listener_kicked\): /);
    assert.match(kicked.textOut, /Phiên đăng nhập vẫn dùng được\. Đóng phiên Zalo Web đó/);
    assert.match(kicked.textOut, /không cần khởi động lại hay đăng nhập lại/);
    assert.match(kicked.textOut, /Chỉ khi đã đóng mà vẫn lỗi lâu: đăng nhập lại trên trang cấu hình \(npx github:vinhmdev\/zano-relay web\)/);
    assert.doesNotMatch(kicked.textOut, /rồi khởi động lại daemon/);
    assert.equal(kicked.json.is_session_lost, false);
    assert.match(kicked.json.advice, /Đóng phiên Zalo Web đó/);

    const unavailable = await show("login_unavailable");
    assert.match(unavailable.textOut, /SỰ CỐ \(chưa mất phiên, daemon tự thử lại\) từ .* \(login_unavailable\): .*phiên chưa chắc đã mất/);
    assert.match(unavailable.textOut, /Kiểm tra mạng; chỉ khi mạng ổn mà vẫn lỗi lâu: đăng nhập lại trên trang cấu hình \(npx github:vinhmdev\/zano-relay web\)/);
    assert.doesNotMatch(unavailable.textOut, /rồi khởi động lại daemon/);
    assert.equal(unavailable.json.is_session_lost, false);

    const failed = await show("login_failed");
    assert.match(failed.textOut, /MẤT PHIÊN từ .* \(login_failed\): Zalo không nhận phiên đã lưu.*Đăng nhập lại bằng mã QR trên trang cấu hình \(npx github:vinhmdev\/zano-relay web\)\. Trên macOS, nghe tin nền tự bật lại ngay sau đó/);
    assert.doesNotMatch(failed.textOut, /khởi động lại daemon/);
    assert.equal(failed.json.is_session_lost, true);
  } finally {
    cleanup();
  }
});

test("--help needs no config, no data dir and no network: a fresh HOME stays empty (npx github:…)", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "zr-cli-help-"));
  try {
    const bin = path.join(home, "bin");
    fs.mkdirSync(bin);
    const cli = path.resolve(import.meta.dirname, "..", "..", "..", "dist", "cli.js");
    fs.symlinkSync(cli, path.join(bin, "zano-relay"));
    const r = spawnSync(path.join(bin, "zano-relay"), ["--help"], { encoding: "utf8", env: { PATH: path.dirname(process.execPath), HOME: home } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^Usage: npx github:vinhmdev\/zano-relay \[options\] \[command\]\n/);
    assert.match(r.stdout, /^ {2}web \[options\] +Mở trang cấu hình/m);
    assert.equal(r.stderr, "");
    assert.deepEqual(fs.readdirSync(home), ["bin"], "nothing written under HOME");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("instance status says whether Zalo accepts the session, from real signals (QA F4): no file, refused (daemon exit 2), saved, connected", async () => {
  const h = harness();
  const home = os.homedir(); // isolatedHome: a temp HOME, so these are its default instance's files
  const data = path.join(home, ".local", "share", "zano-relay");
  const logDir = path.join(home, "Library", "Logs", "zano-relay");
  const run = (...args: string[]) => buildProgram(h.deps).exitOverride().parseAsync(["node", "zano-relay", ...args]);
  const loginLine = async (): Promise<string> => {
    await run("instance", "status");
    // the state, without the " — tài khoản …" that follows it
    return /đăng nhập: (.*?)(?: — tài khoản .*)?$/m.exec(h.out.at(-1) ?? "")?.[1] ?? "";
  };
  // the job is installed and stopped (a fake: never the machine's real launchd); its plist points at this HOME
  let job = launchdJob({ home, running: false });
  h.deps.launchdJobState = async () => job;
  try {
    assert.equal(await loginLine(), "Chưa đăng nhập (đăng nhập trên trang cấu hình: npx github:vinhmdev/zano-relay web)");

    // a real-looking session that Zalo refuses: the daemon exits 2 and the refusal is recorded in the data dir
    saveSession(pathsFor(data).sessionFile, { imei: "IMEI-SECRET", userAgent: "UA", cookie: [] });
    const refusedLogin = () => Promise.reject(Object.assign(new Error("Đăng nhập thất bại"), { name: "ZcaApiError" }));
    h.deps.connect = (paths, log) => ConnectSessionUseCase.execute(paths, log, refusedLogin);
    await assert.rejects(() => run("daemon"), (err: unknown) => err instanceof SessionExpiredError && CliModule.exitCodeFor(err) === 2);
    assert.equal(fileMode(path.join(data, "session-check.json")), "0600");
    assert.match(await loginLine(), /^Đã bị đăng xuất \(Zalo huỷ phiên lúc \d\d:\d\d\): đăng nhập lại trên trang cấu hình, npx github:vinhmdev\/zano-relay web$/);
    await run("instances", "--json");
    const [def] = JSON.parse(h.out.at(-1) ?? "[]") as Array<{ session: string; isLoggedIn: boolean; loginState: { code: string; refusedAt: number | null } }>;
    assert.deepEqual([def?.isLoggedIn, def?.loginState.code], [false, "logged_out"]);
    // the file state names only what the file holds, never "logged_in" beside isLoggedIn false (QA f61147f finding 6)
    assert.equal(def?.session, "saved");
    assert.doesNotMatch(h.out.at(-1) ?? "", /logged_in/);
    assert.ok((def?.loginState.refusedAt ?? 0) > 0);
    assert.doesNotMatch(h.out.join("\n"), /IMEI-SECRET/);
    // `login` needs no --force for a refused session
    await run("login");
    assert.match(h.out.at(-1) ?? "", /Đăng nhập thành công/);

    // a session Zalo accepts, daemon stopped: exactly that, not "logged in"
    saveSession(pathsFor(data).sessionFile, { imei: "IMEI-SECRET", userAgent: "UA", cookie: [] });
    await ConnectSessionUseCase.execute(pathsFor(data), silentLogger, () => Promise.resolve(h.client));
    assert.equal(await loginLine(), "Có phiên đã lưu, dịch vụ đang dừng");
    job = { loaded: false, running: false, pid: null };
    assert.equal(await loginLine(), "Có phiên đã lưu, chưa cài dịch vụ");
    // the owner's live job with the same label (another HOME): this instance has none of its own (QA F1)
    job = launchdJob({ running: true, pid: 81828 });
    assert.equal(await loginLine(), "Có phiên đã lưu, chưa cài dịch vụ");

    // the daemon runs and its listener connected (lease + the listener's own connect event), then disconnected
    job = launchdJob({ home, running: true, pid: process.pid });
    assert.equal(await loginLine(), "Đang chạy, chưa kết nối");
    const db = openDatabase(pathsFor(data).dbFile);
    try {
      const accountId = new SaveAccountUseCase(db).ensureAccount(h.client.ownId); // the account the login saved
      new ListenerLeaseRepository(db).acquire(accountId, { holderId: "daemon-f4", holderKind: "daemon", pid: process.pid, hostname: "test" });
      const listen = new SyncStateRepository(db);
      listen.set(accountId, "listen", { status: "running", checkpoint: { connectedAt: Date.now() } });
      assert.equal(await loginLine(), "Đang chạy, đã kết nối");
      listen.set(accountId, "listen", { status: "running", checkpoint: { connectedAt: null, disconnectedAt: Date.now() } });
      assert.equal(await loginLine(), "Đang chạy, chưa kết nối");
    } finally {
      db.close();
    }

    // a daemon from before session-check.json: its log line is the fallback, and a later connect clears it
    fs.rmSync(data, { recursive: true, force: true });
    saveSession(pathsFor(data).sessionFile, { imei: "IMEI-SECRET", userAgent: "UA", cookie: [] });
    job = launchdJob({ home, running: false });
    fs.mkdirSync(logDir, { recursive: true });
    const later = new Date(Date.now() + 60_000).toISOString();
    fs.writeFileSync(path.join(logDir, "daemon.log"), `${later} ERROR Không đăng nhập được bằng phiên đã lưu (có thể đã hết hạn hoặc bị đăng xuất): Đăng nhập thất bại.\n`);
    assert.match(await loginLine(), /^Đã bị đăng xuất \(Zalo huỷ phiên lúc \d\d:\d\d\)/);
    await run("instance", "status", "--json");
    assert.equal((JSON.parse(h.out.at(-1) ?? "{}") as { isLoggedIn: boolean }).isLoggedIn, false);
    // status says logged out from the log line alone (no session-check.json yet): `login` needs no --force (QA F4 nit)
    assert.equal(fs.existsSync(path.join(data, "session-check.json")), false);
    const before = h.out.length;
    await run("login");
    assert.match(h.out.slice(before).join("\n"), /Đăng nhập thành công/);
    assert.doesNotMatch(h.out.slice(before).join("\n"), /login --force/);
    // put the refused session back for the next step (the QR login above saved a new one and recorded it accepted)
    fs.rmSync(path.join(data, "session-check.json"));
    saveSession(pathsFor(data).sessionFile, { imei: "IMEI-SECRET", userAgent: "UA", cookie: [] });
    fs.appendFileSync(path.join(logDir, "daemon.log"), `${new Date(Date.now() + 90_000).toISOString()} ERROR Không đăng nhập được bằng phiên đã lưu: x\n`);
    assert.match(await loginLine(), /^Đã bị đăng xuất/);
    fs.appendFileSync(path.join(logDir, "daemon.log"), `${new Date(Date.now() + 120_000).toISOString()} INFO Listener đã kết nối\n`);
    assert.equal(await loginLine(), "Có phiên đã lưu, dịch vụ đang dừng");
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
    fs.rmSync(logDir, { recursive: true, force: true });
  }
});

test("sync --phone-sync while the daemon holds the listener: queued for the daemon (no second listener), the CLI prints its result (ADR-0008)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const h = harness();
    const data = path.join(dir, "data");
    await h.run(data, "login");
    const db = openDatabase(pathsFor(data).dbFile);
    const acc = new SaveAccountUseCase(db).ensureAccount(h.client.ownId);
    const leases = new ListenerLeaseRepository(db);
    assert.equal(leases.acquire(acc, leases.newHolder("daemon")).acquired, true);
    // the "daemon": serves the queue whenever the CLI waits
    const served: number[] = [];
    const daemon = new ServePhoneSyncRequestsUseCase(db, async (since) => {
      served.push(since);
      return { status: "done", result: { phone_conversations: 2, phone_unresolved: served.length > 1 ? 1 : 0, messages_new: 7, messages_updated: 0 }, stoppedBecause: null };
    }, silentLogger);
    h.deps.sleep = async () => { await daemon.serveOnce(); };
    await h.run(data, "sync", "--phone-sync", "--since", "30d");
    const out = h.out.join("\n");
    assert.match(out, /Đồng bộ xong/, "the cloud part ran here");
    assert.match(out, /nhờ nó đồng bộ từ điện thoại/);
    assert.match(out, /Đồng bộ từ điện thoại xong \(tiến trình nền\): hội thoại 2, tin mới 7/);
    assert.equal(served.length, 1, "the phone part ran in the daemon, once");
    // the phone range reaches the daemon too (ADR-0009 phone sync range): all history is epoch 0; unresolved ids are counted apart
    await h.run(data, "sync", "--phone-sync", "--since", "all");
    db.close();
    assert.equal(served[1], 0);
    assert.match(h.out.join("\n"), /Đồng bộ từ điện thoại xong \(tiến trình nền\): hội thoại 2 \(không xác định id: 1\), tin mới 7/);
  } finally {
    cleanup();
  }
});

test("logout: a background listener launchd will not let go fails the command and keeps session.json", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const h = harness();
    const data = path.join(dir, "data");
    const cfg = path.join(dir, "config.yaml");
    writeConfigAt(cfg, `data_dir: "${data}"\n`);
    await h.run(data, "login");
    h.deps.sleep = async () => {};
    // this instance's own job, which stays loaded whatever bootout says (never the real launchctl)
    h.deps.launchdJobState = async () => ({ ...launchdJob({ home: os.homedir() }), job: { plistPath: null, arguments: ["/n", "/r/dist/cli.js", "--config", cfg, "daemon", "--launchd"], environment: {}, workingDirectory: "/r" } });
    h.deps.launchdBootout = async () => ({ code: 5 });
    h.deps.launchdBootstrap = async () => ({ code: 0 });
    await assert.rejects(() => buildProgram(h.deps).exitOverride().parseAsync(["node", "zano-relay", "--config", cfg, "logout"]), /vẫn chạy/);
    assert.equal(fs.existsSync(pathsFor(data).sessionFile), true, "the session stays");
    assert.ok(!h.out.join("\n").includes("Đã đăng xuất"));
  } finally {
    cleanup();
  }
});

test("logout: stops and removes the instance's own background listener, then deletes the session; uninstall removes the runtime copies", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const h = harness();
    const data = path.join(dir, "data");
    const cfg = path.join(dir, "config.yaml");
    writeConfigAt(cfg, `data_dir: "${data}"\n`);
    await h.run(data, "login");
    const calls: string[] = [];
    // a fake launchd that has this instance's own job loaded (never the real launchctl)
    h.deps.launchdJobState = async (label) => {
      calls.push(`print ${label}`);
      return calls.includes("bootout local.zano-relay.daemon") ? { loaded: false, running: false, pid: null }
        : { ...launchdJob({ home: os.homedir() }), job: { plistPath: null, arguments: ["/n", "/r/dist/cli.js", "--config", cfg, "daemon", "--launchd"], environment: {}, workingDirectory: "/r" } };
    };
    h.deps.launchdBootout = async (label) => { calls.push(`bootout ${label}`); return { code: 0 }; };
    h.deps.launchdBootstrap = async (file) => { calls.push(`bootstrap ${file}`); return { code: 0 }; };
    await buildProgram(h.deps).exitOverride().parseAsync(["node", "zano-relay", "--config", cfg, "logout"]);
    assert.deepEqual(calls.filter((c) => !c.startsWith("print")), ["bootout local.zano-relay.daemon"]);
    assert.match(h.out.join("\n"), /Đã dừng và gỡ tiến trình nghe tin nền/);
    assert.match(h.out.join("\n"), /Đã đăng xuất/);
    assert.equal(fs.existsSync(pathsFor(data).sessionFile), false);
    assert.ok(!fs.readdirSync(data).some((n) => n.startsWith("session-backup-")), "no copy of the session kept");

    const runtime = path.join(os.homedir(), "Library", "Application Support", "zano-relay", "runtime");
    fs.mkdirSync(path.join(runtime, "0.0.1-old"), { recursive: true });
    await buildProgram(h.deps).exitOverride().parseAsync(["node", "zano-relay", "uninstall"]);
    assert.equal(fs.readdirSync(runtime).length, 0);
    assert.match(h.out.join("\n"), /Đã xoá các bản chép chạy nền/);
    assert.ok(!calls.some((c) => c.startsWith("bootstrap")), "uninstall never installs");
  } finally {
    cleanup();
  }
});

test("sync --phone-sync that the phone declined, or a request that never ran, is not reported as stopped midway or as a missing part to fill in (N1)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    // direct: the phone declines before anything is received
    const h1 = harness();
    const d1 = path.join(dir, "direct");
    await h1.run(d1, "login");
    h1.client.failures.syncMessages = [new Error("Điện thoại đã từ chối yêu cầu.")];
    await assert.rejects(
      () => h1.run(d1, "sync", "--phone-sync", "--since", "all"),
      (err: unknown) => err instanceof Error && /^Kéo từ điện thoại không xong: Điện thoại đã từ chối yêu cầu\./.test(err.message)
        && !/dừng giữa chừng|bổ sung phần còn thiếu/.test(err.message) && CliModule.exitCodeFor(err) === 1,
    );
    const out1 = h1.out.join("\n");
    assert.match(out1, /Đồng bộ từ điện thoại KHÔNG XONG: Điện thoại đã từ chối yêu cầu\./);
    assert.doesNotMatch(out1, /DỪNG GIỮA CHỪNG|bổ sung phần còn thiếu/);

    // through the daemon: it answers error with nothing received
    const h2 = harness();
    const d2 = path.join(dir, "daemon");
    await h2.run(d2, "login");
    const db = openDatabase(pathsFor(d2).dbFile);
    try {
      const acc = new SaveAccountUseCase(db).ensureAccount(h2.client.ownId);
      const leases = new ListenerLeaseRepository(db);
      assert.equal(leases.acquire(acc, leases.newHolder("daemon")).acquired, true);
      const daemon = new ServePhoneSyncRequestsUseCase(db, async () => ({
        status: "error",
        result: { phone_conversations: 0, phone_conversations_received: 0, messages_new: 0, messages_updated: 0 },
        stoppedBecause: "Điện thoại đã từ chối yêu cầu.",
      }), silentLogger);
      h2.deps.sleep = async () => { await daemon.serveOnce(); };
      await assert.rejects(
        () => h2.run(d2, "sync", "--phone-sync", "--since", "all"),
        (err: unknown) => err instanceof Error && /KHÔNG XONG \(tiến trình nền\): Điện thoại đã từ chối yêu cầu\./.test(err.message)
          && !/DỪNG GIỮA CHỪNG|bổ sung phần còn thiếu/.test(err.message) && CliModule.exitCodeFor(err) === 1,
      );
    } finally {
      db.close();
    }
  } finally {
    cleanup();
  }
});

test("sync --phone-sync whose save ran to the end but could not store too many messages says that, not \"dừng giữa chừng\" (QA 49cf253 F2)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    // direct: three messages, all with a time beyond what a JavaScript Date holds (F4): none is stored, all are counted
    const h1 = harness();
    const d1 = path.join(dir, "direct");
    await h1.run(d1, "login");
    const beyondDate = 8.64e15 + 1;
    h1.client.phone = {
      errors: [],
      conversations: [{
        threadId: FRIEND_A, type: 0, lastTs: T0, lastMsgId: "m-c", lastCliMsgId: "cli-m-c", respondedByMe: false, partition: "p1",
        messages: ["m-a", "m-b", "m-c"].map((id) => ({ msgId: id, cliMsgId: `cli-${id}`, uidFrom: FRIEND_A, ts: beyondDate, msgType: 1, status: 4, content: "late" })),
      }],
    };
    await assert.rejects(
      () => h1.run(d1, "sync", "--phone-sync", "--since", "all"),
      (err: unknown) => err instanceof Error && /^Kéo từ điện thoại đã lưu xong nhưng quá nhiều tin không lưu được \(3\/3 tin\)/.test(err.message)
        && /Tin không lưu được sẽ vẫn không lưu được khi chạy lại/.test(err.message)
        && !/dừng giữa chừng|bổ sung phần còn thiếu/.test(err.message) && CliModule.exitCodeFor(err) === 1,
    );
    const out1 = h1.out.join("\n");
    assert.match(out1, /Đồng bộ CHƯA xong \(kéo từ điện thoại đã lưu xong nhưng quá nhiều tin không lưu được\)/);
    assert.match(out1, /Đồng bộ từ điện thoại đã lưu xong nhưng quá nhiều tin không lưu được \(3\/3 tin/);
    assert.match(out1, /Đã lưu: hội thoại 0\/1, 1 hội thoại không có tin nào lưu được, tin mới \d+/);
    assert.doesNotMatch(out1, /DỪNG GIỮA CHỪNG|dừng giữa chừng/);

    // through the daemon: the same words, with the daemon marked
    const h2 = harness();
    const d2 = path.join(dir, "daemon");
    await h2.run(d2, "login");
    const db = openDatabase(pathsFor(d2).dbFile);
    try {
      const acc = new SaveAccountUseCase(db).ensureAccount(h2.client.ownId);
      const leases = new ListenerLeaseRepository(db);
      assert.equal(leases.acquire(acc, leases.newHolder("daemon")).acquired, true);
      const daemon = new ServePhoneSyncRequestsUseCase(db, async () => ({
        status: "error",
        result: {
          phone_conversations: 4, phone_conversations_received: 5, phone_conversations_without_messages: 1, phone_messages_skipped: 9, phone_parts_failed: 0,
          phone_too_many_not_stored: true, messages_new: 30, messages_updated: 0,
        },
        stoppedBecause: "quá nhiều tin không lưu được (9/39 tin; các tin còn lại đã lưu): 9 tin không có thời gian dùng được (đã lưu tin của 4/5 hội thoại điện thoại đã gửi)",
      }), silentLogger);
      h2.deps.sleep = async () => { await daemon.serveOnce(); };
      await assert.rejects(
        () => h2.run(d2, "sync", "--phone-sync", "--since", "all"),
        (err: unknown) => err instanceof Error
          && /^Đồng bộ từ điện thoại \(tiến trình nền\) đã lưu xong nhưng quá nhiều tin không lưu được \(9\/39 tin/.test(err.message)
          && /hội thoại 4\/5/.test(err.message) && /Tin không lưu được sẽ vẫn không lưu được khi chạy lại/.test(err.message)
          && !/DỪNG GIỮA CHỪNG|dừng giữa chừng|bổ sung phần còn thiếu/.test(err.message) && CliModule.exitCodeFor(err) === 1,
      );
    } finally {
      db.close();
    }
  } finally {
    cleanup();
  }
});

test("sync --phone-sync (direct, daemon-error, and legacy v0.1.1 daemon row) never exits 0 or says xong when stopped early", async () => {
  const { dir, cleanup } = tempDir();
  try {
    // 1. Direct CLI sync --phone-sync where the phone pull fails/stops early
    const h1 = harness();
    const d1 = path.join(dir, "direct");
    await h1.run(d1, "login");
    h1.client.phone = { errors: [{ partition: "p0", code: 500 }], conversations: [] };
    await assert.rejects(
      () => h1.run(d1, "sync", "--phone-sync", "--since", "all"),
      (err: unknown) => err instanceof Error && /Kéo từ điện thoại dừng giữa chừng/.test(err.message) && CliModule.exitCodeFor(err) === 1,
    );
    const out1 = h1.out.join("\n");
    assert.doesNotMatch(out1, /Đồng bộ xong:/);
    assert.doesNotMatch(out1, /Đồng bộ từ điện thoại xong/);
    assert.match(out1, /Đồng bộ CHƯA xong/);
    assert.match(out1, /Đồng bộ từ điện thoại DỪNG GIỮA CHỪNG/);

    // 1b. Direct CLI sync --phone-sync where some conversations arrive but a partition fails (F2): stores conversations, exits 1
    h1.out.length = 0;
    h1.client.phone = {
      errors: [{ partition: "p9", code: 500 }],
      conversations: [{
        threadId: FRIEND_A, type: 0, lastTs: T0, lastMsgId: "m-part", lastCliMsgId: "cli-m-part", respondedByMe: false, partition: "p1",
        messages: [{ msgId: "m-part", cliMsgId: "cli-m-part", uidFrom: FRIEND_A, ts: T0, msgType: 1, status: 4, content: "ok" }],
      }],
    };
    await assert.rejects(
      () => h1.run(d1, "sync", "--phone-sync", "--since", "all"),
      (err: unknown) => err instanceof Error && /Kéo từ điện thoại dừng giữa chừng/.test(err.message) && CliModule.exitCodeFor(err) === 1,
    );
    const out1b = h1.out.join("\n");
    assert.doesNotMatch(out1b, /Đồng bộ xong:/);
    assert.match(out1b, /Đồng bộ từ điện thoại DỪNG GIỮA CHỪNG/);
    assert.match(out1b, /điện thoại không gửi được 1 phần lịch sử/);

    // 2. CLI sync --phone-sync queued for daemon when daemon stops early with partial counts
    const h2 = harness();
    const d2 = path.join(dir, "daemon");
    await h2.run(d2, "login");
    const db = openDatabase(pathsFor(d2).dbFile);
    try {
      const acc = new SaveAccountUseCase(db).ensureAccount(h2.client.ownId);
      const leases = new ListenerLeaseRepository(db);
      assert.equal(leases.acquire(acc, leases.newHolder("daemon")).acquired, true);
      const daemon = new ServePhoneSyncRequestsUseCase(db, async () => ({
        status: "error",
        result: { phone_conversations: 12, phone_conversations_received: 623, messages_new: 400, messages_updated: 0 },
        stoppedBecause: "lỗi kết nối (đã lưu 12/623 hội thoại điện thoại đã gửi)",
      }), silentLogger);
      h2.deps.sleep = async () => { await daemon.serveOnce(); };
      await assert.rejects(
        () => h2.run(d2, "sync", "--phone-sync", "--since", "all"),
        (err: unknown) => err instanceof Error
          && /Đồng bộ từ điện thoại DỪNG GIỮA CHỪNG \(tiến trình nền\)/.test(err.message)
          && /hội thoại 12\/623/.test(err.message)
          && CliModule.exitCodeFor(err) === 1,
      );
      assert.doesNotMatch(h2.out.join("\n"), /Đồng bộ từ điện thoại xong/);

      // 3. Legacy v0.1.1 daemon closed row as done with "phone_sync: ..." in result.errors
      h2.deps.sleep = async () => {
        db.prepare("UPDATE phone_sync_requests SET status = 'done', finished_at = ?, result_json = ? WHERE status IN ('queued', 'running')")
          .run(Date.now(), JSON.stringify({ phone_conversations: 9, messages_new: 210, messages_updated: 0, errors: ["phone_sync: cannot store REAL value in INTEGER column messages.ttl"] }));
      };
      await assert.rejects(
        () => h2.run(d2, "sync", "--phone-sync", "--since", "all"),
        (err: unknown) => err instanceof Error
          && /Đồng bộ từ điện thoại DỪNG GIỮA CHỪNG \(tiến trình nền\)/.test(err.message)
          && /cannot store REAL value in INTEGER column messages\.ttl/.test(err.message)
          && /hội thoại 9/.test(err.message)
          && CliModule.exitCodeFor(err) === 1,
      );
    } finally {
      db.close();
    }
  } finally {
    cleanup();
  }
});
