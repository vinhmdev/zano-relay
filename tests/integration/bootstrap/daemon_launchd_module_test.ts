import { spawn } from "node:child_process";
import { mock, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DaemonLaunchdModule } from "../../../src/bootstrap/daemon_launchd_module.ts";
import { UiModule } from "../../../src/bootstrap/ui_module.ts";
import { DatabaseAdapter } from "../../../src/core/database/database_adapter.ts";
import { MigrationAdapter } from "../../../src/core/database/migration_adapter.ts";
import { LoggerAdapter } from "../../../src/core/logging/logger_adapter.ts";
import type { LaunchdKnownState } from "../../../src/core/process/launchd_adapter.ts";
import { LaunchdPlistService } from "../../../src/core/process/launchd_plist_service.ts";
import { AppConfig, type ResolvedConfig } from "../../../src/shared/config/app_config.ts";
import type { QrLoginDriver } from "../../../src/domains/identity/session/index.ts";
import { SessionFileRepository } from "../../../src/domains/identity/session/adapters/session_file_repository.ts";
import { LogoutUseCase } from "../../../src/domains/identity/session/usecases/logout_usecase.ts";
import { SaveAccountUseCase } from "../../../src/domains/identity/account/index.ts";
import { ListenerLeaseRepository } from "../../../src/domains/sync/listener_leases/index.ts";
import { PhoneSyncRequestRepository } from "../../../src/domains/sync/phone_sync_requests/adapters/phone_sync_request_repository.ts";
import { SyncRunRepository } from "../../../src/domains/sync/sync_runs/index.ts";
import { isolatedHome, writeConfig } from "../../support/home_fixture.ts";
import { launchdJob, OWNER_HOME } from "../../support/launchd_fixture.ts";
import { createLaunchdFake } from "../../support/launchd_fake.ts";
import { FakeZaloClient } from "../../support/zalo_client_fake.ts";

const { home } = isolatedHome();
const LABEL = "local.zano-relay.daemon";
const DATA_DIR = path.join(home, ".local", "share", "zano-relay");
const SESSION = path.join(DATA_DIR, "session.json");
const PLIST = path.join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
const RUNTIME = path.join(home, "Library", "Application Support", "zano-relay", "runtime");
writeConfig(path.join(home, ".config", "zano-relay", "config.yaml"), "sync:\n  enabled: false\n");

/** A tiny built package (what `web` would copy): package.json with `files`, dist/cli.js, no dependencies. */
const PACKAGE = path.join(home, "checkout");
fs.mkdirSync(path.join(PACKAGE, "dist"), { recursive: true });
fs.writeFileSync(path.join(PACKAGE, "package.json"), JSON.stringify({ name: "zano-relay", version: "0.1.0", files: ["dist"] }));
fs.writeFileSync(path.join(PACKAGE, "dist", "cli.js"), "// cli\n");
const NODE = path.join(home, "node", "bin", "node");
fs.mkdirSync(path.dirname(NODE), { recursive: true });
fs.writeFileSync(NODE, "");

const config = (): ResolvedConfig => AppConfig.loadAppConfig({});

const fakeLaunchd = (preloaded: Record<string, LaunchdKnownState> = {}) => createLaunchdFake({ home, packageDir: PACKAGE, nodePath: NODE }, preloaded);

const resetFiles = (): void => {
  fs.rmSync(PLIST, { force: true });
  fs.rmSync(RUNTIME, { recursive: true, force: true });
  fs.rmSync(SESSION, { force: true });
};

const { renameSync } = fs;

test("install: copies the build out of the checkout, writes a 0600 plist that runs it with the given node, and bootstraps it", async () => {
  resetFiles();
  const l = fakeLaunchd();
  const r = await DaemonLaunchdModule.install(config(), l.deps);
  assert.equal(r.label, LABEL);
  assert.equal(r.plistFile, PLIST);
  assert.equal(fs.statSync(PLIST).mode & 0o777, 0o600);
  const args = LaunchdPlistService.programArgumentsOf(fs.readFileSync(PLIST, "utf8"));
  assert.deepEqual(args, [NODE, path.join(RUNTIME, r.copy.id, "dist", "cli.js"), "--instance", "default", "daemon", "--launchd"]);
  assert.ok(!args?.some((a) => a.startsWith(PACKAGE)), "never the checkout itself");
  assert.match(fs.readFileSync(PLIST, "utf8"), /<key>WorkingDirectory<\/key>\s*<string>[^<]*Application Support\/zano-relay\/runtime\//);
  const log = path.join(home, "Library", "Logs", "zano-relay", "daemon.log");
  assert.equal(fs.statSync(log).mode & 0o777, 0o600);
  assert.deepEqual(l.writes(), [`bootstrap ${PLIST}`]);
});

test("reinstall of the instance's own loaded job: bootout first, then bootstrap; the old runtime copy is dropped", async () => {
  resetFiles();
  const l = fakeLaunchd();
  const first = await DaemonLaunchdModule.install(config(), l.deps);
  fs.appendFileSync(path.join(PACKAGE, "dist", "cli.js"), "// new build\n");
  const second = await DaemonLaunchdModule.install(config(), l.deps);
  assert.notEqual(second.copy.id, first.copy.id);
  assert.equal(second.isReplaced, true);
  assert.deepEqual(l.writes(), [`bootstrap ${PLIST}`, `bootout ${LABEL}`, `bootstrap ${PLIST}`]);
  assert.deepEqual(fs.readdirSync(RUNTIME), [second.copy.id]);
});

test("a label used by another config, or one whose arguments cannot be read, is never booted out, replaced or written", async () => {
  for (const [why, job, code] of [
    ["another HOME's live daemon", launchdJob({ home: OWNER_HOME }), "daemon_not_installed"],
    ["unreadable arguments", { loaded: true, running: true, pid: 1, job: { plistPath: null, arguments: null, environment: {}, workingDirectory: null } }, "daemon_unknown"],
  ] as const) {
    resetFiles();
    const l = fakeLaunchd({ [LABEL]: job });
    await assert.rejects(() => DaemonLaunchdModule.install(config(), l.deps), (err: unknown) => err instanceof Error && err.name === "DaemonLaunchdError" && (err as Error & { code?: string }).code === code, why);
    const removed = await DaemonLaunchdModule.remove(config(), l.deps);
    assert.equal(removed.isRemoved, false, why);
    assert.deepEqual(l.writes(), [], `${why}: no launchctl write`);
    assert.equal(fs.existsSync(PLIST), false, `${why}: no plist written`);
  }
});

test("node, config or data under ~/Desktop is refused before anything is written (a LaunchAgent hangs there, TCC)", async () => {
  resetFiles();
  const l = fakeLaunchd();
  const desktopNode = path.join(home, "Desktop", "node");
  await assert.rejects(() => DaemonLaunchdModule.install(config(), { ...l.deps, nodePath: desktopNode }), /~\/Desktop/);
  assert.deepEqual(l.writes(), []);
  assert.equal(fs.existsSync(PLIST), false);
});

test("remove (logout): bootout of the own job and its plist deleted; another HOME's plist at the same path is left alone", async () => {
  resetFiles();
  const l = fakeLaunchd();
  await DaemonLaunchdModule.install(config(), l.deps);
  const r = await DaemonLaunchdModule.remove(config(), l.deps);
  assert.equal(r.isRemoved, true);
  assert.equal(fs.existsSync(PLIST), false);
  assert.equal(l.jobs.has(LABEL), false);
  assert.deepEqual(fs.existsSync(RUNTIME) ? fs.readdirSync(RUNTIME) : [], [], "no copy kept once nothing runs it");
  // a plist with this label that runs another HOME's config (not loaded): not ours to delete
  fs.mkdirSync(path.dirname(PLIST), { recursive: true });
  const foreign = LaunchdPlistService.render({
    label: LABEL, programArguments: ["/usr/bin/node", "/opt/zr/dist/cli.js", "--config", "/Users/someone/.config/zano-relay/config.yaml", "daemon", "--launchd"],
    workingDirectory: "/opt/zr", environment: {}, logFile: "/tmp/x.log",
  });
  fs.writeFileSync(PLIST, foreign);
  assert.equal((await DaemonLaunchdModule.remove(config(), l.deps)).isRemoved, false);
  assert.equal(fs.readFileSync(PLIST, "utf8"), foreign);
  fs.rmSync(PLIST);
});

test("a job still loaded after bootout: remove says it still runs and keeps the plist; a reinstall refuses instead of loading a second one", async () => {
  resetFiles();
  const l = fakeLaunchd();
  const installed = await DaemonLaunchdModule.install(config(), l.deps);
  l.stuck.isBootoutStuck = true;
  const r = await DaemonLaunchdModule.remove(config(), l.deps);
  assert.equal(r.isRemoved, false);
  assert.equal(r.isStillRunning, true);
  assert.match(r.message, /vẫn chạy/);
  assert.match(r.message, /mã 5/);
  assert.equal(fs.existsSync(PLIST), true, "the plist of a job launchd still runs stays");
  assert.deepEqual(fs.readdirSync(RUNTIME), [installed.copy.id], "its runtime copy stays");
  await assert.rejects(() => DaemonLaunchdModule.install(config(), l.deps), /vẫn chạy/);
  assert.equal(l.writes().filter((w) => w.startsWith("bootstrap")).length, 1, "no second bootstrap over a job still loaded");
});

test("Bật lại that fails after the stop loads the listener again: a read-only LaunchAgents folder, then a launchd that answers 5 for a while", async () => {
  resetFiles();
  const l = fakeLaunchd();
  await DaemonLaunchdModule.install(config(), l.deps);
  const oldPlist = fs.readFileSync(PLIST, "utf8");
  fs.chmodSync(path.dirname(PLIST), 0o500);
  try {
    await assert.rejects(() => DaemonLaunchdModule.install(config(), l.deps), (err: Error) => err.name === "DaemonLaunchdError" && /Chưa cài lại: EACCES.*Nghe tin nền đã chạy lại\./.test(err.message));
    assert.deepEqual(l.writes().slice(1), [`bootout ${LABEL}`, `bootstrap ${PLIST}`]);
    l.timing.bootstrapErrors = 4;
    await assert.rejects(() => DaemonLaunchdModule.install(config(), l.deps), /chưa chạy lại được \(mã 5\); trang còn thử lại/);
    assert.equal(l.jobs.has(LABEL), false);
    for (let i = 0; i < 500 && !l.jobs.has(LABEL); i++) await new Promise((r) => setTimeout(r, 2));
    assert.equal(l.jobs.has(LABEL), true);
  } finally {
    fs.chmodSync(path.dirname(PLIST), 0o700);
  }
  assert.equal(fs.readFileSync(PLIST, "utf8"), oldPlist);
});

test("Bật lại that fails with the plist already rewritten: a new copy that cannot run is not loaded, the old plist goes back", async () => {
  resetFiles();
  const l = fakeLaunchd();
  const old = await DaemonLaunchdModule.install(config(), l.deps);
  const oldPlist = fs.readFileSync(PLIST, "utf8");
  const cli = path.join(PACKAGE, "dist", "cli.js");
  fs.writeFileSync(cli, "// a newer cli\n");
  const { chmodSync } = fs;
  let isBroken = false;
  // the last step of writing the plist fails, and the new copy is gone
  const broken = mock.method(fs, "chmodSync", (file: fs.PathLike, mode: fs.Mode) => {
    if (file !== PLIST || isBroken) return chmodSync(file, mode);
    isBroken = true;
    for (const id of fs.readdirSync(RUNTIME)) if (!id.startsWith(".") && id !== old.copy.id) fs.rmSync(path.join(RUNTIME, id), { recursive: true });
    throw new Error("EIO: i/o error");
  });
  try {
    await assert.rejects(() => DaemonLaunchdModule.install(config(), l.deps), /EIO.*Nghe tin nền đã chạy lại\./);
  } finally {
    broken.mock.restore();
    fs.writeFileSync(cli, "// cli\n");
  }
  assert.equal(isBroken, true);
  assert.equal(fs.readFileSync(PLIST, "utf8"), oldPlist);
  assert.equal(l.jobs.get(LABEL)?.job?.arguments?.[1], path.join(old.copy.packageDir, "dist", "cli.js"));
});

test("Bật lại on a job that outlives the wait: refused, then the job is loaded again once it has gone; a logout meanwhile ends that", async () => {
  resetFiles();
  const l = fakeLaunchd();
  await DaemonLaunchdModule.install(config(), l.deps);
  l.timing.exitMs = 60_000;
  await assert.rejects(() => DaemonLaunchdModule.install(config(), l.deps), /Chưa cài lại\. .*trang tự chạy lại nó như cũ/);
  for (let i = 0; i < 500 && l.writes().length < 3; i++) await new Promise((r) => setTimeout(r, 2));
  assert.deepEqual(l.writes().slice(1), [`bootout ${LABEL}`, `bootstrap ${PLIST}`]);

  await assert.rejects(() => DaemonLaunchdModule.install(config(), l.deps), /Chưa cài lại/);
  l.timing.exitMs = 1_000;
  assert.equal((await DaemonLaunchdModule.remove(config(), l.deps)).isRemoved, true);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(l.jobs.has(LABEL), false, "logged out: nothing brings the listener back");
});

/** What the loaded job runs: the text of its cli.js; null when nothing is loaded. */
const runningBuild = (l: ReturnType<typeof fakeLaunchd>): string | null => {
  const cli = l.jobs.get(LABEL)?.job?.arguments?.[1];
  return cli === undefined ? null : fs.readFileSync(cli, "utf8");
};
const CLI = path.join(PACKAGE, "dist", "cli.js");
const isBack = async (l: ReturnType<typeof fakeLaunchd>): Promise<void> => {
  for (let i = 0; i < 500 && !l.jobs.has(LABEL); i++) await new Promise((r) => setTimeout(r, 2));
  assert.ok(l.jobs.has(LABEL), "the listener is loaded again");
};
/** An installed, running listener of an older build; the package now holds a newer one. */
async function olderListener(t: TestContext) {
  resetFiles();
  const l = fakeLaunchd();
  await DaemonLaunchdModule.install(config(), l.deps);
  fs.writeFileSync(CLI, "// newer\n");
  t.after(() => fs.writeFileSync(CLI, "// cli\n"));
  return l;
}
const messageOf = async (work: Promise<unknown>): Promise<string> => {
  const err = await work.then(() => null, (e: Error) => e);
  assert.equal(err?.name, "DaemonLaunchdError", String(err));
  return err?.message ?? "";
};
const STILL_TRYING = /Nghe tin nền đang dừng; trang còn thử lại trong khoảng một phút/;

test("Bật lại pressed twice while launchd refuses the new plist four times: both answers promise retries, and the new build is loaded", async (t) => {
  const l = await olderListener(t);
  l.timing.bootstrapErrors = 4;
  assert.match(await messageOf(DaemonLaunchdModule.install(config(), l.deps)), STILL_TRYING);
  assert.match(await messageOf(DaemonLaunchdModule.install(config(), l.deps)), STILL_TRYING);
  assert.equal(l.jobs.has(LABEL), false);
  await isBack(l);
  assert.equal(runningBuild(l), "// newer\n");
  const count = l.writes().length;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(l.writes().length, count, "one watch, and it ends once the job is loaded");
});

test("an install that launchd refuses with nothing loaded keeps trying too: after a good Nâng cấp, and after one refused because the job was slow to stop", async (t) => {
  const upgraded = await olderListener(t);
  await DaemonLaunchdModule.withListenerStopped(config(), upgraded.deps, () => null, () => 1, async () => undefined);
  upgraded.timing.bootstrapErrors = 2;
  assert.match(await messageOf(DaemonLaunchdModule.install(config(), upgraded.deps)), STILL_TRYING);
  await isBack(upgraded);
  assert.equal(runningBuild(upgraded), "// newer\n");

  const slow = await olderListener(t);
  slow.timing.exitMs = 40_000;
  assert.match(await messageOf(DaemonLaunchdModule.withListenerStopped(config(), slow.deps, () => null, () => 1, async () => undefined)), /Chưa nâng cấp gì/);
  slow.timing.now += 60_000;
  slow.timing.bootstrapErrors = 2;
  assert.match(await messageOf(DaemonLaunchdModule.install(config(), slow.deps)), STILL_TRYING);
  await isBack(slow);
  assert.equal(runningBuild(slow), "// newer\n");
});

test("the watch after a refused new plist ends when somebody else loads the job: no warning about it later, and a bootout by hand stays", async (t) => {
  const l = await olderListener(t);
  await DaemonLaunchdModule.withListenerStopped(config(), l.deps, () => null, () => 1, async () => undefined);
  l.timing.bootstrapErrors = 2;
  const logs: string[] = [];
  const log = LoggerAdapter.createLogger("info", (line) => logs.push(line));
  await messageOf(DaemonLaunchdModule.install(config(), { ...l.deps, log }));
  await l.deps.bootstrap(PLIST);
  const count = l.writes().length;
  await new Promise((r) => setTimeout(r, 50));
  l.jobs.delete(LABEL);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(l.writes().length, count);
  assert.deepEqual(logs.filter((line) => line.includes("phút sau khi")), []);
});

test("the watch after a refused new plist looks again when launchctl print fails; prints that keep failing end it with a warning after 10 minutes", async (t) => {
  for (const failedPrints of [1, Infinity]) {
    const l = await olderListener(t);
    l.timing.bootstrapErrors = 2;
    const logs: string[] = [];
    const log = LoggerAdapter.createLogger("info", (line) => logs.push(line));
    assert.match(await messageOf(DaemonLaunchdModule.install(config(), { ...l.deps, log })), STILL_TRYING);
    l.timing.printErrors = failedPrints;
    if (failedPrints === 1) {
      await isBack(l);
      assert.equal(runningBuild(l), "// newer\n");
      continue;
    }
    const count = l.writes().length;
    for (let i = 0; i < 1000 && logs.length === 0; i++) await new Promise((r) => setTimeout(r, 2));
    assert.match(logs.join("\n"), /Sau 10 phút vẫn không đọc được trạng thái nghe tin nền/);
    assert.ok(l.timing.now >= 600_000 && l.timing.now < 700_000, String(l.timing.now));
    l.timing.printErrors = 0;
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(l.writes().length, count, "the watch has ended");
  }
});

/** Đăng xuất as the page and the CLI run it, with a saved session: the refusal's message, or null when it went through. */
async function logout(l: ReturnType<typeof fakeLaunchd>): Promise<string | null> {
  SessionFileRepository.saveSession(SESSION, { imei: "i", userAgent: "UA", cookie: [] });
  const { dataDir, sessionFile } = config().paths;
  return LogoutUseCase.execute({ dataDir, sessionFile }, () => DaemonLaunchdModule.remove(config(), l.deps)).then(() => null, (e: Error) => {
    assert.equal(e.name, "DaemonStillRunningError", String(e));
    return e.message;
  });
}

/** One clock for Date.now and launchd's own time; after a bootout every print takes 15 s (its timeout) and fails. */
function hangingPrints(t: TestContext, l: ReturnType<typeof fakeLaunchd>): { sinceStop: () => number } {
  let now = 1_000_000;
  let stoppedAt: number | null = null;
  const clock = mock.method(Date, "now", () => now);
  t.after(() => clock.mock.restore());
  const real = { ...l.deps };
  l.deps.sleep = async (ms) => {
    await real.sleep?.(ms);
    now += ms;
  };
  l.deps.bootout = async (label) => {
    stoppedAt = now;
    return real.bootout(label);
  };
  l.deps.jobState = async (label) => {
    if (stoppedAt !== null) {
      now += 15_000;
      l.timing.printErrors = 1;
    }
    return real.jobState(label);
  };
  return { sinceStop: () => now - (stoppedAt ?? now) };
}

for (const [what, act] of [
  ["Bật lại", (l: ReturnType<typeof fakeLaunchd>) => messageOf(DaemonLaunchdModule.install(config(), l.deps))],
  ["Nâng cấp", (l: ReturnType<typeof fakeLaunchd>) => messageOf(DaemonLaunchdModule.withListenerStopped(config(), l.deps, () => null, () => 1, async () => undefined))],
  ["Đăng xuất", async (l: ReturnType<typeof fakeLaunchd>) => await logout(l) ?? ""],
] as const) {
  test(`${what} when every launchctl print after the stop hangs for 15 s: answered by the clock, in about 45 s`, async (t) => {
    const l = await olderListener(t);
    // the watch would go on with the fake clock after the answer
    const page = new AbortController();
    l.deps.signal = page.signal;
    const { sinceStop } = hangingPrints(t, l);
    const message = await act(l);
    const waited = sinceStop();
    page.abort();
    assert.ok(waited >= 30_000 && waited <= 46_000, String(waited));
    assert.match(message, /không đọc được trạng thái của nó/);
    assert.doesNotMatch(message, /sau 30 giây/);
  });
}

test("the watch over a job still stopping ends 10 minutes later by the clock, also when every launchctl print hangs for 15 s", async (t) => {
  const l = await olderListener(t);
  const logs: string[] = [];
  l.deps.log = LoggerAdapter.createLogger("info", (line) => logs.push(line));
  const { sinceStop } = hangingPrints(t, l);
  await messageOf(DaemonLaunchdModule.install(config(), l.deps));
  for (let i = 0; i < 1000 && logs.length === 0; i++) await new Promise((r) => setTimeout(r, 2));
  assert.match(logs.join("\n"), /Sau 10 phút vẫn không đọc được trạng thái/);
  assert.ok(sinceStop() >= 600_000 && sinceStop() <= 11.5 * 60_000, String(sinceStop()));
});

test("Bật lại asked for just before a logout: the logout goes first, and the listener is not installed again without a session", async (t) => {
  const l = await olderListener(t);
  const out = logout(l);
  const again = messageOf(DaemonLaunchdModule.install(config(), l.deps));
  assert.equal(await out, null);
  assert.match(await again, /đã đăng xuất trong lúc đó, nên không cài lại/);
  assert.deepEqual([l.jobs.has(LABEL), fs.existsSync(PLIST), fs.existsSync(SESSION)], [false, false, false]);
});

test("Đăng xuất while launchctl print fails: one failure is read again and the logout goes through; a lasting one refuses it with nothing stopped", async (t) => {
  const lasting = await olderListener(t);
  lasting.timing.printErrors = Infinity;
  const refused = await logout(lasting);
  assert.match(refused ?? "", /Không đọc được trạng thái nghe tin nền.*chưa dừng gì\. Thử lại sau ít phút.*phiên đã lưu vẫn giữ nguyên\.$/);
  assert.equal(fs.existsSync(SESSION), true, "the session stays while the listener may run");
  assert.equal(fs.existsSync(PLIST), true);
  assert.deepEqual(lasting.writes().slice(1), [], "nothing was stopped");
  assert.ok(lasting.timing.now <= 2_000, "the owner does not wait long");

  const once = await olderListener(t);
  once.timing.printErrors = 1;
  assert.equal(await logout(once), null);
  assert.deepEqual([once.jobs.has(LABEL), fs.existsSync(PLIST), fs.existsSync(SESSION)], [false, false, false]);
});

test("a job whose arguments cannot be read may be this instance's: Đăng xuất keeps the session and says how to go on", async () => {
  resetFiles();
  const l = fakeLaunchd({ [LABEL]: { loaded: true, running: true, pid: 1, job: { plistPath: null, arguments: null, environment: {}, workingDirectory: null } } });
  assert.match(await logout(l) ?? "", /chạy config nào, nên chưa dừng gì\..*launchctl bootout.*phiên đã lưu vẫn giữ nguyên\.$/);
  assert.equal(fs.existsSync(SESSION), true);
  assert.deepEqual(l.writes(), []);
});

test("Đăng xuất during a watch, with its first print failing: the watch ends, and nothing loads the listener after the logout", async (t) => {
  const l = await olderListener(t);
  l.timing.bootstrapErrors = 2;
  assert.match(await messageOf(DaemonLaunchdModule.install(config(), l.deps)), STILL_TRYING);
  l.timing.printErrors = 1;
  assert.equal(await logout(l), null);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual([l.jobs.has(LABEL), fs.existsSync(PLIST), fs.existsSync(SESSION)], [false, false, false]);
});

test("Đăng xuất that stops the listener but cannot read its state for the whole wait: refused, and the message says it may be off and how to start it", async (t) => {
  const l = await olderListener(t);
  const real = { ...l.deps };
  l.deps.bootout = (label) => {
    l.timing.printErrors = Infinity;
    return real.bootout(label);
  };
  const message = await logout(l) ?? "";
  assert.match(message, /không đọc được trạng thái của nó: nó có thể đã dừng hoặc vẫn chạy.*Chưa đăng xuất.*nếu không đăng xuất nữa.*bấm Bật lại để nó chạy lại\.$/);
  assert.doesNotMatch(message, /vẫn chạy sau khi/);
  assert.deepEqual([fs.existsSync(SESSION), fs.existsSync(PLIST)], [true, true]);
  l.timing.printErrors = 0;
  assert.equal((await DaemonLaunchdModule.install(config(), l.deps)).label, LABEL, "Bật lại starts it again");
  assert.equal(runningBuild(l), "// newer\n");
});

test("the old job was loaded from another path: the watch after a refused new plist loads the new one, also when that old file is gone", async (t) => {
  for (const isGone of [false, true]) {
    const l = await olderListener(t);
    const other = path.join(home, "other.plist");
    fs.copyFileSync(PLIST, other);
    const job = l.jobs.get(LABEL)?.job;
    assert.ok(job);
    job.plistPath = other;
    if (isGone) fs.rmSync(other);
    l.timing.bootstrapErrors = 2;
    assert.match(await messageOf(DaemonLaunchdModule.install(config(), l.deps)), STILL_TRYING);
    await isBack(l);
    assert.equal(l.jobs.get(LABEL)?.job?.plistPath, PLIST, `old file gone: ${isGone}`);
    assert.equal(runningBuild(l), "// newer\n");
    fs.rmSync(other, { force: true });
  }
});

test("an old plist that cannot be read counts as none: Bật lại installs the new build", async (t) => {
  const l = await olderListener(t);
  fs.chmodSync(PLIST, 0o000);
  assert.equal((await DaemonLaunchdModule.install(config(), l.deps)).isReplaced, true);
  assert.equal(runningBuild(l), "// newer\n");
});

test("a failed Bật lại says only what is true: not 'đã chạy lại' when the old node is gone, no retries without a plist, one full stop", async (t) => {
  const dir = path.dirname(PLIST);
  t.after(() => {
    fs.chmodSync(dir, 0o700);
    fs.writeFileSync(NODE, "");
  });
  const noNode = await olderListener(t);
  const newNode = path.join(home, "node", "bin", "node-new");
  fs.writeFileSync(newNode, "");
  fs.rmSync(NODE);
  fs.chmodSync(dir, 0o500);
  const cannotRun = await messageOf(DaemonLaunchdModule.install(config(), { ...noNode.deps, nodePath: newNode }));
  assert.match(cannotRun, /EACCES.*Nghe tin nền chưa chạy được: không còn Node.*bấm Bật lại\.$/);
  assert.doesNotMatch(cannotRun, /đã chạy lại/);
  fs.chmodSync(dir, 0o700);
  fs.writeFileSync(NODE, "");

  const noPlist = await olderListener(t);
  fs.rmSync(PLIST);
  fs.chmodSync(dir, 0o500);
  const nothingToLoad = await messageOf(DaemonLaunchdModule.install(config(), noPlist.deps));
  assert.match(nothingToLoad, /EACCES.*không còn file cài đặt để chạy lại.*bấm Bật lại\.$/);
  assert.doesNotMatch(nothingToLoad, /còn thử lại|đã chạy lại/);
  fs.chmodSync(dir, 0o700);

  const stuck = await olderListener(t);
  fs.rmSync(PLIST);
  stuck.stuck.isBootoutStuck = true;
  const stillThere = await messageOf(DaemonLaunchdModule.install(config(), stuck.deps));
  assert.match(stillThere, /Trang không tự chạy lại được vì không còn file cài đặt/);
  assert.doesNotMatch(stillThere, /trang tự chạy lại nó/);

  for (const why of ["Hết giờ chờ.", "Hết giờ chờ"]) {
    const l = await olderListener(t);
    const failed = await messageOf(DaemonLaunchdModule.withListenerStopped(config(), l.deps, () => null, () => {
      throw new Error(why);
    }, async () => undefined));
    assert.equal(failed, "Chưa nâng cấp xong: Hết giờ chờ. Nghe tin nền đã chạy lại như cũ.");
  }
  const locked = await olderListener(t);
  const broken = mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (to === PLIST) throw new Error("Khoá đang bận.");
    return renameSync(from, to);
  });
  try {
    assert.equal(await messageOf(DaemonLaunchdModule.install(config(), locked.deps)), "Chưa cài lại: Khoá đang bận. Nghe tin nền đã chạy lại.");
  } finally {
    broken.mock.restore();
  }
});

test("web start from a git checkout does not move jobs onto that build unless ZANO_RELAY_DEV_REFRESH=1; install from it still works", async () => {
  resetFiles();
  const l = fakeLaunchd();
  const old = await DaemonLaunchdModule.install(config(), l.deps);
  fs.mkdirSync(path.join(PACKAGE, ".git"), { recursive: true });
  try {
    fs.appendFileSync(path.join(PACKAGE, "dist", "cli.js"), "// checkout build\n");
    assert.deepEqual(await DaemonLaunchdModule.refreshInstalled([config()], l.deps, LoggerAdapter.silentLogger), []);
    assert.deepEqual(l.writes(), [`bootstrap ${PLIST}`], "nothing reinstalled");
    assert.deepEqual(fs.readdirSync(RUNTIME), [old.copy.id], "no copy of the checkout made");
    const dev = { ...l.deps, env: { ZANO_RELAY_DEV_REFRESH: "1" } };
    assert.deepEqual(await DaemonLaunchdModule.refreshInstalled([config()], dev, LoggerAdapter.silentLogger), [LABEL]);
    // a QR login or Bật lại from the checkout installs its build (QA needs it)
    fs.appendFileSync(path.join(PACKAGE, "dist", "cli.js"), "// another checkout build\n");
    const again = await DaemonLaunchdModule.install(config(), l.deps);
    assert.ok(LaunchdPlistService.programArgumentsOf(fs.readFileSync(PLIST, "utf8"))?.[1]?.includes(again.copy.id));
  } finally {
    fs.rmSync(path.join(PACKAGE, ".git"), { recursive: true, force: true });
  }
});

test("web start: a job this autostart installed moves to the new build; a make-installed job is left alone", async () => {
  resetFiles();
  const l = fakeLaunchd();
  const old = await DaemonLaunchdModule.install(config(), l.deps);
  assert.deepEqual(await DaemonLaunchdModule.refreshInstalled([config()], l.deps, LoggerAdapter.silentLogger), [], "same build: nothing to do");
  fs.appendFileSync(path.join(PACKAGE, "dist", "cli.js"), "// newer build\n");
  assert.deepEqual(await DaemonLaunchdModule.refreshInstalled([config()], l.deps, LoggerAdapter.silentLogger), [LABEL]);
  const args = LaunchdPlistService.programArgumentsOf(fs.readFileSync(PLIST, "utf8"));
  assert.ok(!args?.[1]?.includes(old.copy.id));

  resetFiles();
  const make = fakeLaunchd({ [LABEL]: launchdJob({ home }) });
  fs.mkdirSync(path.dirname(PLIST), { recursive: true });
  fs.writeFileSync(PLIST, LaunchdPlistService.render({ label: LABEL, programArguments: ["/usr/local/bin/node", "/opt/zano-relay/dist/cli.js", "daemon", "--launchd"], workingDirectory: "/opt/zano-relay", environment: {}, logFile: "/tmp/d.log" }));
  assert.deepEqual(await DaemonLaunchdModule.refreshInstalled([config()], make.deps, LoggerAdapter.silentLogger), []);
  assert.deepEqual(make.writes(), []);
  fs.rmSync(PLIST);
});

/** Plain node:http with the page's own Origin (writes need it). */
function call(port: number, method: string, p: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1", port, path: `/api/v1${p}`, method,
      headers: {
        host: `127.0.0.1:${port}`,
        ...(payload !== undefined ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)), origin: `http://127.0.0.1:${port}`, "sec-fetch-site": "same-origin" } : {}),
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown> }));
    });
    req.on("error", reject);
    req.end(payload);
  });
}

/** A QR login that is scanned at once. */
const scannedAtOnce: QrLoginDriver = async (hooks) => {
  await hooks.onQr(Buffer.from("89504e470d0a1a0a", "hex"));
  hooks.onScanned("Chủ tài khoản");
  hooks.onCredentials({ imei: "imei-new", userAgent: "UA", cookie: [] });
  return new FakeZaloClient();
};

test("page: a QR login starts the background listener by itself; the card reads launchd and the lease; Bật lại reinstalls; Đăng xuất stops it and deletes the session", async () => {
  resetFiles();
  const l = fakeLaunchd();
  const server = await UiModule.startServer({
    firstInstance: "default", globals: {}, port: 0, log: LoggerAdapter.silentLogger, connect: async () => new FakeZaloClient(),
    launchdJobState: (label) => l.deps.jobState(label), kickstart: async () => ({ code: 0 }), loginDriver: scannedAtOnce,
    uiDir: path.join(home, "no-ui"), home, userHome: home, daemonLaunchd: l.deps,
  });
  const api = (method: string, p: string, body?: unknown) => call(server.port, method, `/instances/default${p}`, method === "GET" ? undefined : (body ?? {}));
  try {
    const before = await api("GET", "/daemon");
    assert.equal(before.json.state, "needs_login");
    assert.equal(before.json.can_reinstall, false);
    assert.equal((await api("POST", "/daemon/install")).json.error !== undefined, true, "no session: nothing to start");
    assert.deepEqual(l.writes(), []);

    assert.equal((await api("POST", "/login")).status, 202);
    for (let i = 0; i < 100 && !l.writes().some((w) => w.startsWith("bootstrap")); i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(l.writes(), [`bootstrap ${PLIST}`], "the login installed and started it");
    const login = await api("GET", "/login");
    assert.equal(login.json.can_restart_daemon, false, "nothing to restart by hand any more");

    // launchd runs it; until the daemon holds the lease it is starting, then listening
    assert.equal((await api("GET", "/daemon")).json.state, "starting");
    // the job's process takes the lease (this test process stands in for it: a live pid)
    const pid = process.pid;
    l.jobs.set(LABEL, { ...l.jobs.get(LABEL)!, pid });
    const db = DatabaseAdapter.openDatabase(path.join(DATA_DIR, "zano-relay.db"));
    const account = new SaveAccountUseCase(db).ensureAccount("uid-1");
    const leases = new ListenerLeaseRepository(db);
    assert.equal(leases.acquire(account, leases.newHolder("daemon")).acquired, true);
    db.close();
    const listening = await api("GET", "/daemon");
    assert.equal(listening.json.state, "listening");
    assert.equal(listening.json.pid, pid);
    assert.equal(listening.json.is_autostart, true);
    assert.equal(listening.json.last_message_at, null);
    assert.deepEqual([listening.json.running_build, listening.json.update_by, listening.json.update_command], ["current", null, null]);
    // the page is now another build than the one it installed (a refresh that failed, or the page started first)
    const cli = path.join(PACKAGE, "dist", "cli.js");
    fs.writeFileSync(cli, "// the page's newer cli\n");
    const older = await api("GET", "/daemon");
    assert.deepEqual([older.json.state, older.json.running_build, older.json.update_by], ["listening", "older", "reinstall"]);
    fs.writeFileSync(cli, "// cli\n");

    // killed and not yet restarted by launchd: an error state with Bật lại
    l.jobs.set(LABEL, { ...l.jobs.get(LABEL)!, running: false, pid: null, lastExitCode: 143 });
    const stopped = await api("GET", "/daemon");
    assert.equal(stopped.json.state, "stopped");
    assert.match(String(stopped.json.message), /mã thoát 143/);
    assert.equal(stopped.json.can_reinstall, true);
    const again = await api("POST", "/daemon/install");
    assert.equal(again.status, 202);
    assert.deepEqual(l.writes().slice(1), [`bootout ${LABEL}`, `bootstrap ${PLIST}`]);
    assert.equal((await api("POST", "/daemon/stop")).status, 404, "there is no stop route");

    const out = await api("POST", "/logout");
    assert.equal(out.status, 200);
    assert.equal(out.json.had_session, true);
    assert.equal(out.json.is_daemon_removed, true);
    assert.equal(fs.existsSync(SESSION), false);
    assert.equal(fs.existsSync(PLIST), false);
    assert.equal(l.jobs.has(LABEL), false);
    assert.equal((await api("GET", "/daemon")).json.state, "needs_login");
    assert.equal((await api("GET", "/login")).json.session_state, "no_session");
    assert.ok(!fs.readdirSync(DATA_DIR).some((n) => n.startsWith("session-backup-")), "logout keeps no copy of the session");
  } finally {
    await server.close();
  }
});

test("page: Đăng xuất while launchd will not let the job go is refused (409) and keeps session.json, so the daemon cannot rewrite it", async () => {
  resetFiles();
  SessionFileRepository.saveSession(SESSION, { imei: "i", userAgent: "UA", cookie: [] });
  const l = fakeLaunchd();
  await DaemonLaunchdModule.install(config(), l.deps);
  l.stuck.isBootoutStuck = true;
  const server = await UiModule.startServer({
    firstInstance: "default", globals: {}, port: 0, log: LoggerAdapter.silentLogger, connect: async () => new FakeZaloClient(),
    launchdJobState: (label) => l.deps.jobState(label), kickstart: async () => ({ code: 0 }),
    uiDir: path.join(home, "no-ui"), home, userHome: home, daemonLaunchd: l.deps,
  });
  try {
    const out = await call(server.port, "POST", "/instances/default/logout", {});
    assert.equal(out.status, 409);
    assert.equal((out.json.error as { code: string }).code, "busy");
    assert.match((out.json.error as { message: string }).message, /vẫn chạy.*Chưa đăng xuất.*vẫn có thể tự dừng sau đó; nếu không đăng xuất nữa.*bấm Bật lại/);
    assert.equal(fs.existsSync(SESSION), true, "the session stays while the daemon may still use it");
    assert.equal(fs.existsSync(PLIST), true);
    l.stuck.isBootoutStuck = false;
    const retry = await call(server.port, "POST", "/instances/default/logout", {});
    assert.equal(retry.status, 200);
    assert.equal(fs.existsSync(SESSION), false);
  } finally {
    await server.close();
  }
});

test("without the autostart wired (tests, no launchd) the card's routes are not mounted and logout only deletes the session", async () => {
  resetFiles();
  SessionFileRepository.saveSession(SESSION, { imei: "i", userAgent: "UA", cookie: [] });
  const server = await UiModule.startServer({
    firstInstance: "default", globals: {}, port: 0, log: LoggerAdapter.silentLogger, connect: async () => new FakeZaloClient(),
    launchdJobState: async () => ({ loaded: false, running: false, pid: null }), kickstart: async () => ({ code: 0 }),
    uiDir: path.join(home, "no-ui"), home, userHome: home,
  });
  try {
    assert.equal((await call(server.port, "GET", "/instances/default/daemon")).status, 404);
    const out = await call(server.port, "POST", "/instances/default/logout", {});
    assert.equal(out.json.had_session, true);
    assert.equal(out.json.is_daemon_removed, false);
    assert.equal(fs.existsSync(SESSION), false);
  } finally {
    await server.close();
  }
});

test("page: Đăng xuất during a background phone pull ends it on the page: 'Các lần đồng bộ gần đây' no longer lists it as running", async () => {
  resetFiles();
  SessionFileRepository.saveSession(SESSION, { imei: "i", userAgent: "UA", cookie: [] });
  const l = fakeLaunchd();
  await DaemonLaunchdModule.install(config(), l.deps);
  // a real process stands in for the daemon: launchd's bootout kills it mid-pull, before it can close its own rows
  const daemon = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const exited = new Promise<void>((resolve) => daemon.once("exit", () => resolve()));
  const pid = daemon.pid ?? 0;
  l.jobs.set(LABEL, { ...l.jobs.get(LABEL)!, pid });
  const jobs = l.jobs;
  l.deps.bootout = async (label) => {
    daemon.kill("SIGKILL");
    await exited;
    jobs.delete(label);
    return { code: 0 };
  };
  const db = DatabaseAdapter.openDatabase(path.join(DATA_DIR, "zano-relay.db"));
  let runId = 0;
  try {
    MigrationAdapter.migrate(db);
    db.exec("UPDATE sync_runs SET status = 'error' WHERE status = 'running'; UPDATE phone_sync_requests SET status = 'cancelled' WHERE status IN ('queued', 'running'); DELETE FROM listener_leases");
    const account = new SaveAccountUseCase(db).ensureAccount("uid-1");
    const leases = new ListenerLeaseRepository(db);
    assert.equal(leases.acquire(account, leases.newHolder("daemon", pid)).acquired, true);
    const request = new PhoneSyncRequestRepository(db).create(account, Date.now() - 30 * 86_400_000, "daemon");
    assert.equal(new PhoneSyncRequestRepository(db).claimQueued(pid)?.id, request.id);
    runId = new SyncRunRepository(db).startRun(account, "sync", pid, true, request.sinceMs);
    new PhoneSyncRequestRepository(db).setRunId(request.id, runId);
  } finally {
    db.close();
  }
  const server = await UiModule.startServer({
    firstInstance: "default", globals: {}, port: 0, log: LoggerAdapter.silentLogger, connect: async () => new FakeZaloClient(),
    launchdJobState: (label) => l.deps.jobState(label), kickstart: async () => ({ code: 0 }),
    uiDir: path.join(home, "no-ui"), home, userHome: home, daemonLaunchd: l.deps,
  });
  const runOf = async (): Promise<Record<string, unknown> | undefined> => {
    const runs = (await call(server.port, "GET", "/instances/default/sync")).json.recent_runs as Array<Record<string, unknown>>;
    return runs.find((r) => r.id === runId);
  };
  try {
    assert.equal((await runOf())?.status, "running", "the daemon is alive and pulling");
    const out = await call(server.port, "POST", "/instances/default/logout", {});
    assert.equal(out.status, 200, JSON.stringify(out.json));
    assert.equal(out.json.is_daemon_removed, true);

    const run = await runOf();
    assert.equal(run?.status, "error");
    assert.match(String(run?.reason), /tiến trình chạy lượt này đã dừng giữa chừng/);
    assert.equal(typeof run?.finished_at, "number");
    assert.equal((await call(server.port, "GET", `/instances/default/sync-runs/${runId}`)).json.status, "error");
    const requests = await call(server.port, "GET", "/instances/default/phone-sync-requests");
    assert.equal(requests.json.open_request, null, "the request of the killed daemon is closed too");
  } finally {
    daemon.kill("SIGKILL");
    await exited;
    await server.close();
  }
});

test("second Bật lại while stopped (and bootstrap failure on new build) starts a comeback watch for the newly written plist", async () => {
  resetFiles();
  const l = fakeLaunchd();
  const ac = new AbortController();
  const deps = { ...l.deps, signal: ac.signal };
  try {
    const first = await DaemonLaunchdModule.install(config(), deps);
    l.timing.bootstrapErrors = 4;
    fs.writeFileSync(path.join(PACKAGE, "dist", "cli.js"), "// build v2\n");
    // 1. First Bật lại (isReplaced=true) fails bootstrap -> starts watch for PLIST, job stays unloaded
    await assert.rejects(() => DaemonLaunchdModule.install(config(), deps), /Nghe tin nền đang dừng; trang còn thử lại/);
    assert.equal(l.jobs.has(LABEL), false);

    // 2. Second Bật lại while unloaded (isReplaced=false) on build v3, bootstrap still fails twice then recovers
    fs.writeFileSync(path.join(PACKAGE, "dist", "cli.js"), "// build v3\n");
    l.timing.bootstrapErrors = 4;
    await assert.rejects(() => DaemonLaunchdModule.install(config(), deps), /Nghe tin nền đang dừng; trang còn thử lại/);
    assert.equal(l.jobs.has(LABEL), false);
    for (let i = 0; i < 500 && !l.jobs.has(LABEL); i++) await new Promise((r) => setTimeout(r, 2));
    assert.equal(l.jobs.has(LABEL), true, "second Bật lại watch brought the listener back");
    const runningCli = l.jobs.get(LABEL)?.job?.arguments?.[1] ?? "";
    assert.ok(!runningCli.includes(first.copy.id), "must run the newly written build, not the first copy");
  } finally {
    ac.abort();
    fs.writeFileSync(path.join(PACKAGE, "dist", "cli.js"), "// cli\n");
  }
});

test("reinstall from a different old plistPath retries the new PLIST on bootstrap failure, and unrunnable recover never claims restarted", async () => {
  resetFiles();
  const customOldPlist = path.join(home, "custom-old.plist");
  const missingCli = path.join(home, "missing-old", "dist", "cli.js");
  const oldArgs = [NODE, path.join(PACKAGE, "dist", "cli.js"), "--instance", "default", "daemon", "--launchd"];
  fs.writeFileSync(customOldPlist, LaunchdPlistService.render({ label: LABEL, programArguments: oldArgs, workingDirectory: PACKAGE, environment: {}, logFile: path.join(home, "o.log") }));
  const l = fakeLaunchd({
    [LABEL]: { loaded: true, running: true, pid: 7777, lastExitCode: null, job: { plistPath: customOldPlist, arguments: oldArgs, environment: {}, workingDirectory: null } },
  });
  const ac = new AbortController();
  const deps = { ...l.deps, signal: ac.signal };
  try {
    l.timing.bootstrapErrors = 3;
    await assert.rejects(
      () => DaemonLaunchdModule.install(config(), deps),
      (err: Error) => err.message.includes(`bootstrap ${PLIST}`) && err.message.includes("trang còn thử lại"),
    );
    for (let i = 0; i < 500 && !l.jobs.has(LABEL); i++) await new Promise((r) => setTimeout(r, 2));
    assert.equal(l.jobs.has(LABEL), true);
    assert.equal(l.jobs.get(LABEL)?.job?.plistPath, PLIST, "watch loaded the NEW PLIST, not customOldPlist");
  } finally {
    ac.abort();
    fs.rmSync(customOldPlist, { force: true });
  }

  // Unrunnable recover: old job pointed to missingCli (and no plist text on disk), prepare(true) fails -> must NOT call bootstrap or claim restarted
  resetFiles();
  const bad = fakeLaunchd({
    [LABEL]: { loaded: true, running: true, pid: 8888, lastExitCode: null, job: { plistPath: customOldPlist, arguments: [NODE, missingCli, "--instance", "default", "daemon", "--launchd"], environment: {}, workingDirectory: null } },
  });
  fs.mkdirSync(path.dirname(PLIST), { recursive: true });
  fs.chmodSync(path.dirname(PLIST), 0o500);
  try {
    await assert.rejects(
      () => DaemonLaunchdModule.install(config(), bad.deps),
      (err: Error) => /không còn file cài đặt để chạy lại/.test(err.message) && !/đã chạy lại/.test(err.message) && !/còn thử lại/.test(err.message),
    );
    assert.deepEqual(bad.writes(), [`bootout ${LABEL}`], "bootstrap is never called for an unrunnable plist");
  } finally {
    fs.chmodSync(path.dirname(PLIST), 0o700);
  }
});

test("the old job ran from another path whose file is gone: a Bật lại that fails after the stop loads this instance's own runnable plist", async (t) => {
  const l = await olderListener(t);
  const job = l.jobs.get(LABEL)?.job;
  assert.ok(job);
  job.plistPath = path.join(home, "gone.plist");
  const dir = path.dirname(PLIST);
  fs.chmodSync(dir, 0o500);
  try {
    assert.match(await messageOf(DaemonLaunchdModule.install(config(), l.deps)), /EACCES.*Nghe tin nền đã chạy lại\.$/);
  } finally {
    fs.chmodSync(dir, 0o700);
  }
  assert.equal(l.jobs.get(LABEL)?.job?.plistPath, PLIST);
});
