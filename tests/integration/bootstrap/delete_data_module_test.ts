import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CliModule } from "../../../src/bootstrap/cli_module.ts";
import { DaemonLaunchdModule, type DaemonLaunchdDeps } from "../../../src/bootstrap/daemon_launchd_module.ts";
import { DeleteDataModule } from "../../../src/bootstrap/delete_data_module.ts";
import { DatabaseAdapter } from "../../../src/core/database/database_adapter.ts";
import { MigrationAdapter } from "../../../src/core/database/migration_adapter.ts";
import type { LaunchdJobState } from "../../../src/core/process/launchd_adapter.ts";
import { LaunchdPlistService } from "../../../src/core/process/launchd_plist_service.ts";
import type { CliDeps } from "../../../src/shared/cli/cli_context_adapter.ts";
import { AppConfig, type ResolvedConfig } from "../../../src/shared/config/app_config.ts";
import { SaveAccountUseCase } from "../../../src/domains/identity/account/index.ts";
import { SessionFileRepository } from "../../../src/domains/identity/session/adapters/session_file_repository.ts";
import { ListenerLeaseRepository } from "../../../src/domains/sync/listener_leases/index.ts";
import { SyncRunRepository } from "../../../src/domains/sync/sync_runs/index.ts";
import { isolatedHome, writeConfig } from "../../support/home_fixture.ts";
import { launchdJob } from "../../support/launchd_fixture.ts";
import { FakeZaloClient } from "../../support/zalo_client_fake.ts";

// a temp HOME: the owner's ~/.local/share/zano-relay and real launchd labels are never seen
const { home } = isolatedHome();
const DATA_DIR = path.join(home, ".local", "share", "zano-relay");
const CONFIG_DIR = path.join(home, ".config", "zano-relay");
const LAUNCH_AGENTS = path.join(home, "Library", "LaunchAgents");
const RUNTIME = path.join(home, "Library", "Application Support", "zano-relay", "runtime");

/** A tiny built package (what `web` copies for the background listener). */
const PACKAGE = path.join(home, "checkout");
fs.mkdirSync(path.join(PACKAGE, "dist"), { recursive: true });
fs.writeFileSync(path.join(PACKAGE, "package.json"), JSON.stringify({ name: "zano-relay", version: "0.1.0", files: ["dist"] }));
fs.writeFileSync(path.join(PACKAGE, "dist", "cli.js"), "// cli\n");
const NODE = path.join(home, "node", "bin", "node");
fs.mkdirSync(path.dirname(NODE), { recursive: true });
fs.writeFileSync(NODE, "");

const reset = (): void => {
  for (const d of [path.join(home, ".local"), path.join(home, ".config"), path.join(home, "Library")]) fs.rmSync(d, { recursive: true, force: true });
  writeConfig(path.join(CONFIG_DIR, "config.yaml"), "sync:\n  enabled: false\n");
};

/** The CLI with fake launchd seams (never the real launchctl) and every write recorded. */
function harness(launchd: Record<string, LaunchdJobState> = {}) {
  const out: string[] = [];
  const writes: string[] = [];
  const deps: CliDeps = {
    connect: async () => new FakeZaloClient(),
    loginQr: async () => new FakeZaloClient(),
    out: (t) => out.push(t),
    onSignal: () => () => {},
    exit: () => {},
    sleep: async () => {},
    launchdJobState: async (label) => launchd[label] ?? { loaded: false, running: false, pid: null },
    launchdBootstrap: async (file) => { writes.push(`bootstrap ${file}`); return { code: 0 }; },
    launchdBootout: async (label) => { writes.push(`bootout ${label}`); return { code: 0 }; },
    isPortFree: async () => true,
  };
  const run = (...args: string[]) => CliModule.buildProgram(deps).exitOverride().parseAsync(["node", "zano-relay", ...args]);
  return { out, writes, run };
}

/** Everything a used instance holds in its data dir, plus a file delete-data does not know (kept). */
function fillDataDir(dir: string): string[] {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = DatabaseAdapter.openDatabase(path.join(dir, "zano-relay.db"));
  MigrationAdapter.migrate(db);
  new SaveAccountUseCase(db).ensureAccount("uid-1");
  db.close();
  SessionFileRepository.saveSession(path.join(dir, "session.json"), { imei: "IMEI", userAgent: "UA", cookie: [], fake: true });
  const extra = ["session-check.json", "qr.png", "session-backup-20261210T101500123Z.json", "zano-relay.db-wal", "zano-relay.db-shm"];
  for (const f of extra) fs.writeFileSync(path.join(dir, f), "x", { mode: 0o600 });
  fs.mkdirSync(path.join(dir, "media", "2026"), { recursive: true });
  fs.writeFileSync(path.join(dir, "media", "2026", "a.jpg"), "jpg");
  fs.writeFileSync(path.join(dir, "notes.txt"), "mine");
  return ["zano-relay.db", "session.json", ...extra, "media"];
}

test("delete-data without --yes only lists what it would delete; nothing is deleted", async () => {
  reset();
  const names = fillDataDir(DATA_DIR);
  const h = harness();
  await h.run("delete-data");
  const text = h.out.join("\n");
  for (const n of names) assert.ok(text.includes(path.join(DATA_DIR, n)), `lists ${n}: ${text}`);
  assert.doesNotMatch(text, /notes\.txt/);
  assert.match(text, /Chưa xoá gì\. Để xoá thật: npx github:vinhmdev\/zano-relay delete-data --yes$/m);
  for (const n of names) assert.ok(fs.existsSync(path.join(DATA_DIR, n)), `${n} still there`);
  assert.deepEqual(h.writes, []);
});

test("delete-data --yes deletes the default instance's data and keeps config, logs, unknown files and the named instances under instances/", async () => {
  reset();
  const h = harness();
  await h.run("instance", "create", "work");
  const workDir = path.join(DATA_DIR, "instances", "work");
  assert.ok(fs.existsSync(path.join(workDir, "instance.json")), "work lives under the default data dir");
  const workNames = fillDataDir(workDir);
  const names = fillDataDir(DATA_DIR);
  const logDir = path.join(home, "Library", "Logs", "zano-relay");
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(path.join(logDir, "daemon.log"), "log\n");

  await h.run("delete-data", "--yes");
  for (const n of names) assert.equal(fs.existsSync(path.join(DATA_DIR, n)), false, `${n} deleted`);
  assert.deepEqual(fs.readdirSync(DATA_DIR).sort(), ["instances", "notes.txt"], "no copy, no lock, no temp file left");
  for (const n of workNames) assert.ok(fs.existsSync(path.join(workDir, n)), `work's ${n} untouched`);
  assert.ok(fs.existsSync(path.join(CONFIG_DIR, "config.yaml")), "config kept");
  assert.ok(fs.existsSync(path.join(logDir, "daemon.log")), "log kept");
  assert.match(h.out.join("\n"), /đã xoá hẳn/);
  assert.deepEqual(h.writes, [], "nothing loaded: no bootout");

  // again: nothing left to delete
  await h.run("delete-data", "--yes");
  assert.match(h.out.at(-1) ?? "", /không có dữ liệu nào để xoá/);
});

test("delete-data honours --instance and ZANO_RELAY_INSTANCE: only that instance's data dir is touched", async () => {
  reset();
  const h = harness();
  await h.run("instance", "create", "work");
  const workDir = path.join(DATA_DIR, "instances", "work");
  const workNames = fillDataDir(workDir);
  const names = fillDataDir(DATA_DIR);

  await h.run("delete-data", "--instance", "work");
  assert.match(h.out.at(-1) ?? "", /delete-data --yes --instance work$/m);
  await h.run("delete-data", "--yes", "--instance", "work");
  for (const n of workNames) assert.equal(fs.existsSync(path.join(workDir, n)), false, `work's ${n} deleted`);
  assert.ok(fs.existsSync(path.join(workDir, "instance.json")), "the instance marker stays");
  for (const n of names) assert.ok(fs.existsSync(path.join(DATA_DIR, n)), `default's ${n} untouched`);

  fillDataDir(workDir);
  process.env.ZANO_RELAY_INSTANCE = "work";
  try {
    await h.run("delete-data", "--yes");
  } finally {
    delete process.env.ZANO_RELAY_INSTANCE;
  }
  assert.equal(fs.existsSync(path.join(workDir, "session.json")), false);
  assert.ok(fs.existsSync(path.join(DATA_DIR, "session.json")), "default untouched");
});

test("delete-data refuses while the instance's launchd job is loaded or unreadable: nothing deleted, never a bootout, tells to Đăng xuất", async () => {
  reset();
  const names = fillDataDir(DATA_DIR);
  const label = AppConfig.loadAppConfig({}).instance.launchdLabel;
  const unreadable: LaunchdJobState = { loaded: true, running: true, pid: 7 };
  for (const state of [launchdJob({ home }), launchdJob({ home, running: false }), unreadable]) {
    const h = harness({ [label]: state });
    for (const args of [["delete-data"], ["delete-data", "--yes"]]) {
      await assert.rejects(h.run(...args), (err: Error) => {
        assert.match(err.message, /^Chưa xoá gì: /);
        assert.match(err.message, /Đăng xuất trước trên trang cấu hình \(npx github:vinhmdev\/zano-relay web → Đăng nhập → Đăng xuất\)/);
        return true;
      });
    }
    assert.deepEqual(h.writes, []);
    for (const n of names) assert.ok(fs.existsSync(path.join(DATA_DIR, n)), `${n} kept`);
  }
  // the same label running another install's config (another HOME) does not use this data
  const h = harness({ [label]: launchdJob() });
  await h.run("delete-data", "--yes");
  assert.equal(fs.existsSync(path.join(DATA_DIR, "session.json")), false);
  assert.deepEqual(h.writes, [], "another install's job is never booted out");
});

test("delete-data refuses while a listener holds the session (live lease) or a QR login holds the login lock", async () => {
  reset();
  fillDataDir(DATA_DIR);
  const dbFile = path.join(DATA_DIR, "zano-relay.db");
  const db = DatabaseAdapter.openDatabase(dbFile);
  const leases = new ListenerLeaseRepository(db);
  const holder = leases.newHolder("daemon");
  assert.equal(leases.acquire(1, holder).acquired, true);
  db.close();
  const h = harness();
  await assert.rejects(h.run("delete-data", "--yes"), /Chưa xoá gì: một tiến trình đang nghe tin bằng phiên này \(daemon, pid \d+[\s\S]*Đăng xuất/);
  assert.ok(fs.existsSync(dbFile));
  const db2 = DatabaseAdapter.openDatabase(dbFile);
  new ListenerLeaseRepository(db2).release(1, holder.holderId);
  db2.close();

  // a QR login in another live process (the parent of this test process)
  fs.writeFileSync(path.join(DATA_DIR, "login.lock"), JSON.stringify({ pid: process.ppid }), { mode: 0o600 });
  await assert.rejects(h.run("delete-data", "--yes"), /đăng nhập QR khác/);
  assert.ok(fs.existsSync(path.join(DATA_DIR, "session.json")));
  assert.ok(fs.existsSync(path.join(DATA_DIR, "login.lock")), "the other process's lock is left alone");
  fs.rmSync(path.join(DATA_DIR, "login.lock"));
  await h.run("delete-data", "--yes");
  assert.equal(fs.existsSync(dbFile), false);
});

test("delete-data refuses while a terminal `sync` or `listen` runs (live run row, no lease): it would write session.json back", async () => {
  reset();
  fillDataDir(DATA_DIR);
  const dbFile = path.join(DATA_DIR, "zano-relay.db");
  const h = harness();
  for (const start of [(r: SyncRunRepository) => r.startRun(1, "sync"), (r: SyncRunRepository) => r.startRun(1, "listen")]) {
    const db = DatabaseAdapter.openDatabase(dbFile);
    const runs = new SyncRunRepository(db);
    const runId = start(runs);
    db.close();
    for (const args of [["delete-data"], ["delete-data", "--yes"]]) {
      await assert.rejects(h.run(...args), /Chưa xoá gì: một lượt (sync|listen) đang chạy \(pid \d+\)[\s\S]*rồi chạy lại/);
    }
    assert.ok(fs.existsSync(path.join(DATA_DIR, "session.json")));
    const db2 = DatabaseAdapter.openDatabase(dbFile);
    new SyncRunRepository(db2).finishRun(runId, "done", {});
    db2.close();
  }
  // a run whose process is gone holds nothing
  const db = DatabaseAdapter.openDatabase(dbFile);
  db.prepare("INSERT INTO sync_runs (account_id, command, status, started_at, pid, heartbeat_at, phone_sync) VALUES (1, 'sync', 'running', ?, 999999, ?, 0)").run(Date.now(), Date.now());
  db.close();
  await h.run("delete-data", "--yes");
  assert.equal(fs.existsSync(dbFile), false);
});

test("delete-data with phone sync data (phone sync range): a page phone pull in progress refuses; requests, progress and ranged runs go with the database; a database an older build left at migration 7 still works", async () => {
  reset();
  fillDataDir(DATA_DIR);
  const dbFile = path.join(DATA_DIR, "zano-relay.db");
  const h = harness();
  // a page phone pull in progress: it holds the listener lease as phone_sync, its request is open with progress
  const db = DatabaseAdapter.openDatabase(dbFile);
  const leases = new ListenerLeaseRepository(db);
  const holder = leases.newHolder("phone_sync");
  assert.equal(leases.acquire(1, holder).acquired, true);
  const runId = new SyncRunRepository(db).startRun(1, "sync", process.pid, true, 0);
  db.prepare(`INSERT INTO phone_sync_requests (account_id, since_ms, status, run_by, requested_at, started_at, pid, progress_json, run_id)
    VALUES (1, 0, 'running', 'ui', ?, ?, ?, '{"stage":"receiving"}', ?)`).run(Date.now(), Date.now(), process.pid, runId);
  db.close();
  await assert.rejects(h.run("delete-data", "--yes"), /Chưa xoá gì: một tiến trình đang nghe tin bằng phiên này \(phone_sync, pid \d+/);
  assert.ok(fs.existsSync(dbFile));

  // it ended: the request (with its progress) and the ranged run are rows of the database, deleted with it
  const db2 = DatabaseAdapter.openDatabase(dbFile);
  new ListenerLeaseRepository(db2).release(1, holder.holderId);
  new SyncRunRepository(db2).finishRun(runId, "done", {});
  db2.prepare("UPDATE phone_sync_requests SET status = 'done', finished_at = ?").run(Date.now());
  db2.close();
  await h.run("delete-data", "--yes");
  assert.equal(fs.existsSync(dbFile), false);
  assert.deepEqual(fs.readdirSync(DATA_DIR).filter((f) => f.startsWith("zano-relay.db")), [], "no -wal/-shm, no copy");

  // a database an older build left at migration 7 (no 0008-0010 columns): read as it is, never migrated, still checked
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const old = DatabaseAdapter.openDatabase(dbFile);
  MigrationAdapter.migrate(old, MigrationAdapter.loadMigrations().filter((m) => m.version <= 7));
  new SaveAccountUseCase(old).ensureAccount("uid-1");
  old.prepare("INSERT INTO sync_runs (account_id, command, status, started_at, pid, heartbeat_at, phone_sync) VALUES (1, 'sync', 'running', ?, ?, ?, 1)").run(Date.now(), process.pid, Date.now());
  old.close();
  await assert.rejects(h.run("delete-data", "--yes"), /Chưa xoá gì: một lượt sync đang chạy/);
  const check = DatabaseAdapter.openDatabase(dbFile);
  assert.equal((check.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v, 7, "delete-data does not migrate");
  check.prepare("UPDATE sync_runs SET status = 'done'").run();
  check.close();
  await h.run("delete-data", "--yes");
  assert.equal(fs.existsSync(dbFile), false);
});

test("delete-data never deletes a media folder that is, contains or sits in instances/ or another instance's data dir", async () => {
  reset();
  const h = harness();
  await h.run("instance", "create", "work");
  const workDir = path.join(DATA_DIR, "instances", "work");
  const workNames = fillDataDir(workDir);
  for (const media of [path.join(DATA_DIR, "instances"), DATA_DIR + "/instances/work/media", path.join(DATA_DIR, "instances", "work")]) {
    fillDataDir(DATA_DIR);
    writeConfig(path.join(CONFIG_DIR, "config.yaml"), `sync:\n  enabled: false\nmedia:\n  dir: ${media}\n`);
    await h.run("delete-data");
    assert.match(h.out.at(-1) ?? "", new RegExp(`Không xoá thư mục media ${media.replace(/[/.]/g, "\\$&")}`));
    await h.run("delete-data", "--yes");
    assert.match(h.out.at(-1) ?? "", /Không xoá thư mục media/);
    assert.equal(fs.existsSync(path.join(DATA_DIR, "session.json")), false, "the rest is deleted");
    for (const n of workNames) assert.ok(fs.existsSync(path.join(workDir, n)), `work's ${n} untouched (media ${media})`);
  }
});

/** A fake launchd for DaemonLaunchdModule (install writes real plists and runtime copies under the temp HOME). */
function fakeLaunchd() {
  const jobs = new Map<string, LaunchdJobState>();
  const deps: DaemonLaunchdDeps = {
    home, userHome: home, packageDir: PACKAGE, nodePath: NODE, sleep: async () => {}, env: {},
    jobState: async (label) => jobs.get(label) ?? { loaded: false, running: false, pid: null },
    bootstrap: async (file) => {
      const xml = fs.readFileSync(file, "utf8");
      const label = /<key>Label<\/key>\s*<string>([^<]+)<\/string>/.exec(xml)?.[1] ?? "";
      jobs.set(label, {
        loaded: true, running: true, pid: 5000, lastExitCode: null,
        job: { plistPath: file, arguments: LaunchdPlistService.programArgumentsOf(xml), environment: { PATH: "/usr/bin" }, workingDirectory: null },
      });
      return { code: 0 };
    },
    bootout: async (label) => {
      jobs.delete(label);
      return { code: 0 };
    },
  };
  return { deps, jobs };
}

test("delete-data drops the instance's own unloaded plist and its runtime copy only when no other instance runs that copy", async () => {
  reset();
  await harness().run("instance", "create", "work");
  const config = (instance: string): ResolvedConfig => AppConfig.loadAppConfig({ instance });
  const l = fakeLaunchd();
  const own = await DaemonLaunchdModule.install(config("default"), l.deps);
  const work = await DaemonLaunchdModule.install(config("work"), l.deps);
  assert.equal(own.copy.id, work.copy.id, "same build: one shared copy");
  fillDataDir(DATA_DIR);

  // loaded: refused
  await assert.rejects(DeleteDataModule.execute(config("default"), l.deps, true), /Chưa xoá gì: tiến trình nghe tin nền/);
  assert.ok(fs.existsSync(own.plistFile));

  // logged out by hand (job unloaded, plist left): the plist goes, the copy work still runs stays
  l.jobs.delete(own.label);
  const listed = (await DeleteDataModule.execute(config("default"), l.deps, false)).join("\n");
  assert.ok(listed.includes(own.plistFile));
  assert.doesNotMatch(listed, /bản chép chạy nền/, "the shared copy is not listed");
  await DeleteDataModule.execute(config("default"), l.deps, true);
  assert.equal(fs.existsSync(own.plistFile), false);
  assert.ok(fs.existsSync(work.plistFile), "work's plist untouched");
  assert.deepEqual(fs.readdirSync(RUNTIME).filter((n) => !n.startsWith(".")), [work.copy.id]);
  assert.equal(l.jobs.get(work.label)?.loaded, true, "work keeps running");

  // work, once unloaded: its plist and the copy nobody else runs go too
  l.jobs.delete(work.label);
  fillDataDir(path.join(DATA_DIR, "instances", "work"));
  const workListed = (await DeleteDataModule.execute(config("work"), l.deps, false)).join("\n");
  assert.ok(workListed.includes(path.join(RUNTIME, work.copy.id)), workListed);
  await DeleteDataModule.execute(config("work"), l.deps, true);
  assert.equal(fs.existsSync(work.plistFile), false);
  assert.deepEqual(fs.readdirSync(RUNTIME).filter((n) => !n.startsWith(".")), []);
  assert.deepEqual(fs.readdirSync(LAUNCH_AGENTS), []);
  assert.equal(os.homedir(), home, "everything above ran under the temp HOME");
});
