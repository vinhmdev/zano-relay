import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DaemonLaunchdModule } from "../../../src/bootstrap/daemon_launchd_module.ts";
import { InstanceUpgradeModule } from "../../../src/bootstrap/instance_upgrade_module.ts";
import { UiModule } from "../../../src/bootstrap/ui_module.ts";
import { DatabaseAdapter } from "../../../src/core/database/database_adapter.ts";
import { MigrationAdapter } from "../../../src/core/database/migration_adapter.ts";
import { LoggerAdapter } from "../../../src/core/logging/logger_adapter.ts";
import { AppConfig } from "../../../src/shared/config/app_config.ts";
import { SessionFileRepository } from "../../../src/domains/identity/session/adapters/session_file_repository.ts";
import { LogoutUseCase } from "../../../src/domains/identity/session/usecases/logout_usecase.ts";
import { SaveAccountUseCase } from "../../../src/domains/identity/account/index.ts";
import { ListenerLeaseRepository } from "../../../src/domains/sync/listener_leases/index.ts";
import { isolatedHome, writeConfig } from "../../support/home_fixture.ts";
import { createLaunchdFake } from "../../support/launchd_fake.ts";
import { launchdJob, OWNER_HOME } from "../../support/launchd_fixture.ts";
import { FakeZaloClient } from "../../support/zalo_client_fake.ts";

const { home } = isolatedHome();
const LABEL = "local.zano-relay.daemon";
const DATA_DIR = path.join(home, ".local", "share", "zano-relay");
const PLIST = path.join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
const PACKAGE = path.join(home, "checkout");
const CLI = path.join(PACKAGE, "dist", "cli.js");
const NODE = path.join(home, "node", "bin", "node");
writeConfig(path.join(home, ".config", "zano-relay", "config.yaml"), "sync:\n  enabled: false\n");
for (const [file, text] of [
  [path.join(PACKAGE, "package.json"), JSON.stringify({ name: "zano-relay", version: "0.1.0", files: ["dist"] })], [CLI, "// old build\n"], [NODE, ""],
] as const) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

const ALL = MigrationAdapter.loadMigrations();
/** The build before this one knew all but the last two migrations. */
const OLD = ALL.slice(0, -2);
const config = () => AppConfig.loadAppConfig({});
const dbFile = (): string => config().paths.dbFile;
const hashOf = (file: string): string => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const appliedCount = (): number => {
  const db = DatabaseAdapter.openReadOnlyDatabase(dbFile());
  try {
    return ALL.length - MigrationAdapter.pendingMigrations(db).length;
  } finally {
    db.close();
  }
};

/** An instance as an older build left it: its database, and (optionally) its background listener, installed and running. */
async function oldInstance(o: { hasListener?: boolean; leasePid?: number } = {}) {
  for (const dir of [DATA_DIR, path.dirname(PLIST), path.join(home, "Library", "Application Support")]) fs.rmSync(dir, { recursive: true, force: true });
  fs.writeFileSync(CLI, "// old build\n");
  const db = DatabaseAdapter.openDatabase(dbFile());
  MigrationAdapter.migrate(db, OLD);
  if (o.leasePid !== undefined) {
    const leases = new ListenerLeaseRepository(db);
    const account = new SaveAccountUseCase(db).ensureAccount("uid-1");
    assert.equal(leases.acquire(account, { ...leases.newHolder("daemon"), pid: o.leasePid }).acquired, true);
  }
  db.close();
  const launchd = createLaunchdFake({ home, packageDir: PACKAGE, nodePath: NODE });
  if (o.hasListener !== false) await DaemonLaunchdModule.install(config(), launchd.deps);
  launchd.calls.length = 0;
  const oldPlist = fs.existsSync(PLIST) ? fs.readFileSync(PLIST, "utf8") : null;
  fs.writeFileSync(CLI, "// new build\n");
  return { launchd, oldPlist };
}

async function openPage(t: TestContext, launchd: ReturnType<typeof createLaunchdFake>) {
  const server = await UiModule.startServer({
    firstInstance: "default", globals: {}, port: 0, log: LoggerAdapter.silentLogger, connect: async () => new FakeZaloClient(),
    launchdJobState: (label) => launchd.deps.jobState(label), kickstart: async () => ({ code: 0 }),
    uiDir: path.join(home, "no-ui"), home, userHome: home, daemonLaunchd: launchd.deps,
  });
  t.after(() => server.close());
  return (method: string, p: string): Promise<{ status: number; json: { [key: string]: unknown; error?: { code: string; message: string } } }> => new Promise((resolve, reject) => {
    const payload = method === "GET" ? undefined : "{}";
    const req = http.request({
      host: "127.0.0.1", port: server.port, path: `/api/v1${p}`, method,
      headers: {
        host: `127.0.0.1:${server.port}`,
        ...(payload ? { "content-type": "application/json", "content-length": "2", origin: `http://127.0.0.1:${server.port}`, "sec-fetch-site": "same-origin" } : {}),
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString("utf8")) as { error?: { code: string; message: string } } }));
    });
    req.on("error", reject);
    req.end(payload);
  });
}

const firstOf = (json: Record<string, unknown>): Record<string, unknown> => (json.instances as Array<Record<string, unknown>>)[0] ?? {};

test("opening the page on an older database writes nothing: the file is the same, the listener keeps running, every route says upgrade_needed", async (t) => {
  const { launchd, oldPlist } = await oldInstance();
  const before = hashOf(dbFile());
  const files = fs.readdirSync(DATA_DIR).sort();
  const api = await openPage(t, launchd);
  assert.deepEqual(await DaemonLaunchdModule.refreshInstalled([config()], launchd.deps, LoggerAdapter.silentLogger), [], "web start leaves the old listener: the new one would migrate");
  const summary = firstOf((await api("GET", "/instances")).json);
  assert.equal(summary.is_openable, true);
  assert.equal(summary.is_upgrade_needed, true);
  for (const p of ["/status", "/login", "/sync", "/drafts", "/send-attempts", "/ping-targets", "/daemon"]) {
    const r = await api("GET", `/instances/default${p}`);
    assert.equal(r.status, 409, p);
    assert.equal(r.json.error?.code, "upgrade_needed", p);
  }
  assert.match((await api("POST", "/instances/default/login")).json.error?.message ?? "", /Bấm Nâng cấp/);
  assert.equal(hashOf(dbFile()), before);
  assert.deepEqual(fs.readdirSync(DATA_DIR).sort(), files, "no file added, not even the data dir marker");
  assert.deepEqual(launchd.writes(), []);
  assert.equal(fs.readFileSync(PLIST, "utf8"), oldPlist);
});

test("Nâng cấp stops the old listener, migrates, then installs it from this build; two presses run once; a later press has nothing to do", async (t) => {
  const { launchd, oldPlist } = await oldInstance();
  const { deps } = launchd;
  let appliedAtStop = -1;
  // the old listener takes a moment to stop: the second press arrives meanwhile
  const slow = { ...deps, bootout: async (label: string) => {
    appliedAtStop = appliedCount();
    await new Promise((r) => setTimeout(r, 150));
    return deps.bootout(label);
  } };
  const api = await openPage(t, { ...launchd, deps: slow });
  const [first, second] = await Promise.all([api("POST", "/instances/default/upgrade"), api("POST", "/instances/default/upgrade")]);
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(first.json.applied_migration_count, 2);
  assert.equal(first.json.is_listener_reinstalled, true);
  assert.deepEqual(second.json, first.json);
  assert.equal(appliedAtStop, OLD.length, "nothing was migrated before the old listener was told to stop");
  assert.deepEqual(launchd.writes(), [`bootout ${LABEL}`, `bootstrap ${PLIST}`]);
  assert.notEqual(fs.readFileSync(PLIST, "utf8"), oldPlist, "the plist runs the new copy");
  assert.equal((await api("GET", "/instances/default/status")).status, 200);
  assert.equal(firstOf((await api("GET", "/instances")).json).is_upgrade_needed, false);
  assert.equal((await api("POST", "/instances/default/upgrade")).json.applied_migration_count, 0);
  assert.equal(launchd.writes().length, 2);
});

test("a first run from `web` alone: no database yet, it is created and nothing asks for an upgrade", async (t) => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  const launchd = createLaunchdFake({ home, packageDir: PACKAGE, nodePath: NODE });
  const api = await openPage(t, launchd);
  assert.equal(firstOf((await api("GET", "/instances")).json).is_upgrade_needed, false);
  assert.equal((await api("GET", "/instances/default/status")).status, 200);
  assert.equal(appliedCount(), ALL.length);
  assert.deepEqual(launchd.writes(), []);
});

test("no listener installed: only the database is upgraded, and none is started", async () => {
  const { launchd } = await oldInstance({ hasListener: false });
  const r = await InstanceUpgradeModule.execute(config(), launchd.deps, LoggerAdapter.silentLogger);
  assert.deepEqual([r.appliedMigrationCount, r.isListenerReinstalled], [2, false]);
  assert.deepEqual(launchd.writes(), []);
});

test("refused with nothing changed: another process holds the listener, launchd will not let go, the job cannot be read", async (t) => {
  const refused = async (launchd: ReturnType<typeof createLaunchdFake>, pattern: RegExp, writes: string[]): Promise<void> => {
    const api = await openPage(t, launchd);
    const r = await api("POST", "/instances/default/upgrade");
    assert.equal(r.status, 409);
    assert.match(r.json.error?.message ?? "", pattern);
    assert.equal(appliedCount(), OLD.length);
    assert.deepEqual(launchd.writes(), writes);
  };
  // this test process stands in for another live listener: launchd's own job has another pid
  await refused((await oldInstance({ leasePid: process.pid })).launchd, new RegExp(`pid ${process.pid}`), []);
  const held = (await oldInstance()).launchd;
  held.stuck.isBootoutStuck = true;
  await refused(held, /Chưa nâng cấp gì/, [`bootout ${LABEL}`]);
  const unreadable = (await oldInstance({ hasListener: false })).launchd;
  unreadable.jobs.set(LABEL, { loaded: true, running: true, pid: 1, job: { plistPath: null, arguments: null, environment: {}, workingDirectory: null } });
  await refused(unreadable, /không đụng tới nó/, []);
});

test("the lease of the instance's own job does not block: that job is the one being stopped", async () => {
  const { launchd } = await oldInstance({ leasePid: process.pid });
  launchd.jobs.set(LABEL, { ...launchd.jobs.get(LABEL)!, pid: process.pid });
  assert.equal((await InstanceUpgradeModule.execute(config(), launchd.deps, LoggerAdapter.silentLogger)).isListenerReinstalled, true);
});

test("launchd gives no pid for the own job: its lease counts as ours before the stop, but whoever holds the listener after it is somebody else", async () => {
  const withLeases = (work: (leases: ListenerLeaseRepository, account: number) => void): void => {
    const db = DatabaseAdapter.openDatabase(dbFile());
    work(new ListenerLeaseRepository(db), new SaveAccountUseCase(db).ensureAccount("uid-1"));
    db.close();
  };
  const noPid = async () => {
    const { launchd } = await oldInstance();
    launchd.jobs.set(LABEL, { ...launchd.jobs.get(LABEL)!, pid: null });
    return launchd;
  };
  const stopping = (launchd: ReturnType<typeof createLaunchdFake>, onStop: () => void) =>
    ({ ...launchd.deps, bootout: (label: string) => { onStop(); return launchd.deps.bootout(label); } });

  const taken = await noPid();
  // our job lets go and a `listen` in the Terminal (this test process stands in for it) takes the listener at once
  const takeOver = stopping(taken, () => withLeases((leases, account) => {
    assert.equal(leases.acquire(account, { ...leases.newHolder("listen"), pid: process.pid }).acquired, true);
  }));
  await assert.rejects(() => InstanceUpgradeModule.execute(config(), takeOver, LoggerAdapter.silentLogger), new RegExp(`Lệnh listen trong Terminal \\(pid ${process.pid}\\).*chạy lại như cũ`));
  assert.equal(appliedCount(), OLD.length, "nothing migrated under the other listener");
  assert.deepEqual(taken.writes(), [`bootout ${LABEL}`, `bootstrap ${PLIST}`]);

  const released = await noPid();
  withLeases((leases, account) => leases.acquire(account, { ...leases.newHolder("daemon"), pid: process.pid }));
  const letGo = stopping(released, () => {
    const db = DatabaseAdapter.openDatabase(dbFile());
    db.prepare("DELETE FROM listener_leases").run();
    db.close();
  });
  assert.equal((await InstanceUpgradeModule.execute(config(), letGo, LoggerAdapter.silentLogger)).isListenerReinstalled, true);
});

test("a label another install uses is left alone; this instance's own data is still upgraded", async () => {
  const { launchd } = await oldInstance({ hasListener: false });
  launchd.jobs.set(LABEL, launchdJob({ home: OWNER_HOME }));
  const r = await InstanceUpgradeModule.execute(config(), launchd.deps, LoggerAdapter.silentLogger);
  assert.deepEqual([r.appliedMigrationCount, r.isListenerReinstalled], [2, false]);
  assert.deepEqual(launchd.writes(), []);
});

test("a failed migration starts the old listener again from its own plist, and the database stays as it was", async () => {
  const { launchd, oldPlist } = await oldInstance();
  const db = DatabaseAdapter.openDatabase(dbFile());
  // the checksum no longer matches: migrate refuses before applying anything
  db.prepare("UPDATE schema_migrations SET checksum = 'x' WHERE version = 1").run();
  db.close();
  await assert.rejects(() => InstanceUpgradeModule.execute(config(), launchd.deps, LoggerAdapter.silentLogger), /Chưa nâng cấp xong: .*Nghe tin nền đã chạy lại như cũ/);
  assert.equal(appliedCount(), OLD.length);
  assert.deepEqual(launchd.writes(), [`bootout ${LABEL}`, `bootstrap ${PLIST}`]);
  assert.equal(fs.readFileSync(PLIST, "utf8"), oldPlist);
});

test("a listener that does not come back is no error: the data is upgraded and the message says what to press", async () => {
  const { launchd } = await oldInstance();
  launchd.stuck.isBootstrapStuck = true;
  const r = await InstanceUpgradeModule.execute(config(), launchd.deps, LoggerAdapter.silentLogger);
  assert.equal(r.appliedMigrationCount, 2);
  assert.equal(r.isListenerReinstalled, false);
  assert.match(r.message, /bấm Bật lại/);
});

const upgrade = (launchd: ReturnType<typeof createLaunchdFake>) => InstanceUpgradeModule.execute(config(), launchd.deps, LoggerAdapter.silentLogger);
async function until(isTrue: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !isTrue(); i++) await new Promise((r) => setTimeout(r, 2));
  assert.ok(isTrue());
}

test("the listener stopped for Nâng cấp comes back when launchctl print fails at its install: the new build is loaded, or loaded by the watch", async () => {
  for (const bootstrapErrors of [0, 2]) {
    const { launchd, oldPlist } = await oldInstance();
    const real = { ...launchd.deps };
    // the stop is read normally; every print after it fails for a while
    launchd.deps.jobState = async (label) => {
      const state = await real.jobState(label);
      if (launchd.writes().length === 1 && !launchd.jobs.has(LABEL)) launchd.timing.printErrors = 6;
      return state;
    };
    launchd.timing.bootstrapErrors = bootstrapErrors;
    const r = await upgrade(launchd);
    assert.deepEqual([r.appliedMigrationCount, r.isListenerReinstalled], [2, bootstrapErrors === 0], r.message);
    await until(() => launchd.jobs.has(LABEL));
    assert.notEqual(fs.readFileSync(PLIST, "utf8"), oldPlist);
  }
});

const SESSION = path.join(DATA_DIR, "session.json");
const saveSession = (): void => SessionFileRepository.saveSession(SESSION, { imei: "i", userAgent: "UA", cookie: [] });
/** Run `act` once, as another process would, at the first print after the data was upgraded. */
function afterMigration(launchd: ReturnType<typeof createLaunchdFake>, act: () => void | Promise<void>): void {
  const real = { ...launchd.deps };
  let isDone = false;
  launchd.deps.jobState = async (label) => {
    if (!isDone && appliedCount() === ALL.length) {
      isDone = true;
      await act();
    }
    return real.jobState(label);
  };
}

test("Nâng cấp and Đăng xuất started together, in both orders: both end, and no listener is left after the logout", async () => {
  for (const isLogoutFirst of [false, true]) {
    const { launchd } = await oldInstance();
    saveSession();
    const { dataDir, sessionFile } = config().paths;
    const logout = () => LogoutUseCase.execute({ dataDir, sessionFile }, () => DaemonLaunchdModule.remove(config(), launchd.deps));
    const started = isLogoutFirst ? [logout(), upgrade(launchd)] : [upgrade(launchd), logout()];
    await Promise.all(started);
    assert.equal(appliedCount(), ALL.length);
    assert.deepEqual([launchd.jobs.has(LABEL), fs.existsSync(PLIST), fs.existsSync(SESSION)], [false, false, false], `logout first: ${isLogoutFirst}`);
  }
});

test("a logout by another process between the upgrade and its install is not undone: no plist written, nothing loaded, and the message says why", async () => {
  for (const gone of [[PLIST, SESSION], [PLIST], [SESSION]]) {
    const { launchd } = await oldInstance();
    saveSession();
    afterMigration(launchd, () => gone.forEach((file) => fs.rmSync(file)));
    const r = await upgrade(launchd);
    assert.deepEqual([r.appliedMigrationCount, r.isListenerReinstalled], [2, false]);
    if (gone.includes(SESSION)) assert.match(r.message, /^Đã nâng cấp dữ liệu\. Tài khoản đã đăng xuất.*Đăng nhập lại bằng mã QR/);
    else assert.match(r.message, /Tiến trình khác đã đổi file cài đặt/);
    assert.equal(fs.existsSync(PLIST), !gone.includes(PLIST));
    assert.deepEqual(launchd.writes(), [`bootout ${LABEL}`]);
  }
});

test("a job another process loads between the upgrade and its install, with prints failing: its changed plist is kept, and nothing says the listener is stopped", async () => {
  for (const isOther of [true, false]) {
    const { launchd, oldPlist } = await oldInstance();
    saveSession();
    const text = isOther ? (oldPlist ?? "").replace("<string>daemon</string>", "<string>--data-dir</string><string>/tmp/other</string><string>daemon</string>") : oldPlist ?? "";
    afterMigration(launchd, async () => {
      fs.writeFileSync(PLIST, text);
      await launchd.deps.bootstrap(PLIST);
      launchd.timing.printErrors = 4;
    });
    const r = await upgrade(launchd);
    const pid = launchd.jobs.get(LABEL)?.pid;
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(pid);
    assert.equal(launchd.jobs.get(LABEL)?.pid, pid, "the job keeps running");
    assert.match(r.message, /Không đọc được trạng thái nghe tin nền/);
    assert.doesNotMatch(r.message, /Nghe tin nền đang dừng|chưa chạy lại/);
    if (isOther) assert.equal(fs.readFileSync(PLIST, "utf8"), text, "another install's plist is not overwritten");
  }
});

test("a listener that takes 20 s to exit (launchd's older kill limit) is waited for: the upgrade goes through", async () => {
  const { launchd } = await oldInstance();
  launchd.timing.exitMs = 20_000;
  assert.deepEqual(await upgrade(launchd).then((r) => [r.appliedMigrationCount, r.isListenerReinstalled]), [2, true]);
});

test("a listener that outlives the wait: refused with the data as it was, and the old job is loaded again once it has gone", async () => {
  const { launchd, oldPlist } = await oldInstance();
  launchd.timing.exitMs = 60_000;
  await assert.rejects(() => upgrade(launchd), /sau hơn 30 giây nó vẫn chạy\. Chưa nâng cấp gì\. .*Nếu nó dừng trong 10 phút tới, trang tự chạy lại nó như cũ/);
  assert.equal(appliedCount(), OLD.length);
  assert.deepEqual(launchd.writes(), [`bootout ${LABEL}`], "nothing is loaded over a job still there");
  launchd.timing.bootstrapErrors = 1;
  await until(() => launchd.writes().length === 3);
  assert.deepEqual(launchd.writes(), [`bootout ${LABEL}`, `bootstrap ${PLIST}`, `bootstrap ${PLIST}`]);
  assert.equal(launchd.jobs.get(LABEL)?.loaded, true);
  assert.equal(fs.readFileSync(PLIST, "utf8"), oldPlist, "the old build, from its own plist");

  launchd.timing.exitMs = 0;
  assert.equal((await upgrade(launchd)).isListenerReinstalled, true, "the next press works");
});

test("Nâng cấp again while the old job is still stopping: the new listener stays the only one, nothing brings the old one back", async () => {
  const { launchd, oldPlist } = await oldInstance();
  launchd.timing.exitMs = 60_000;
  await assert.rejects(() => upgrade(launchd), /Chưa nâng cấp gì/);
  launchd.timing.exitMs = 1_000;
  assert.equal((await upgrade(launchd)).isListenerReinstalled, true);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(launchd.writes(), [`bootout ${LABEL}`, `bootout ${LABEL}`, `bootstrap ${PLIST}`]);
  assert.notEqual(fs.readFileSync(PLIST, "utf8"), oldPlist);
});

test("the watch ends with a warning after 10 minutes of a job that stays loaded: a bootout by hand later is not undone", async () => {
  const { launchd } = await oldInstance();
  launchd.stuck.isBootoutStuck = true;
  const logs: string[] = [];
  const log = LoggerAdapter.createLogger("info", (line) => logs.push(line));
  await assert.rejects(() => InstanceUpgradeModule.execute(config(), { ...launchd.deps, log }, log), /Chưa nâng cấp gì/);
  await until(() => logs.some((line) => line.includes("vẫn chạy 10 phút sau khi được yêu cầu dừng")));
  assert.ok(launchd.timing.now >= 600_000 && launchd.timing.now < 700_000, String(launchd.timing.now));
  launchd.jobs.delete(LABEL);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(launchd.writes(), [`bootout ${LABEL}`]);
});

test("closing the page ends the watch: nothing is loaded afterwards, and the plist stays for the next macOS login or Nâng cấp", async () => {
  const { launchd, oldPlist } = await oldInstance();
  launchd.timing.exitMs = 60_000;
  const page = new AbortController();
  await assert.rejects(() => InstanceUpgradeModule.execute(config(), { ...launchd.deps, signal: page.signal }, LoggerAdapter.silentLogger), /Chưa nâng cấp gì/);
  page.abort();
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(launchd.writes(), [`bootout ${LABEL}`]);
  assert.equal(fs.readFileSync(PLIST, "utf8"), oldPlist);
  launchd.timing.now += 60_000;
  assert.equal((await upgrade(launchd)).isListenerReinstalled, true, "the owner opens the page again and presses Nâng cấp");
});

test("after a failed migration launchd may answer 5 once while it clears the old job: the listener is loaded on the second try", async () => {
  const { launchd } = await oldInstance();
  const db = DatabaseAdapter.openDatabase(dbFile());
  db.prepare("UPDATE schema_migrations SET checksum = 'x' WHERE version = 1").run();
  db.close();
  launchd.timing.bootstrapErrors = 1;
  await assert.rejects(() => upgrade(launchd), /Nghe tin nền đã chạy lại như cũ/);
  assert.equal(launchd.jobs.get(LABEL)?.loaded, true);
  assert.deepEqual(launchd.writes(), [`bootout ${LABEL}`, `bootstrap ${PLIST}`, `bootstrap ${PLIST}`]);
});

test("reinstall right after Nâng cấp keeps retrying if launchd temporarily rejects bootstrap", async () => {
  const { launchd } = await oldInstance();
  const ac = new AbortController();
  const deps = { ...launchd.deps, signal: ac.signal };
  try {
    launchd.timing.bootstrapErrors = 3;
    const r = await InstanceUpgradeModule.execute(config(), deps, LoggerAdapter.silentLogger);
    assert.equal(r.appliedMigrationCount, 2);
    assert.equal(r.isListenerReinstalled, false);
    assert.match(r.message, /trang còn thử lại/);
    assert.equal(launchd.jobs.has(LABEL), false);
    await until(() => launchd.jobs.has(LABEL));
    assert.equal(launchd.jobs.get(LABEL)?.loaded, true);
  } finally {
    ac.abort();
  }
});
