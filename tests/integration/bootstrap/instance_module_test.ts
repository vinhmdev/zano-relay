import { spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import YAML from "yaml";
import { CliModule } from "../../../src/bootstrap/cli_module.ts";
import { InstanceModule, type InstanceStatus } from "../../../src/bootstrap/instance_module.ts";
import { HttpPortInUseError } from "../../../src/bootstrap/mcp_module.ts";
import { DatabaseAdapter } from "../../../src/core/database/database_adapter.ts";
import { LaunchdAdapter, type LaunchdJobState } from "../../../src/core/process/launchd_adapter.ts";
import type { CliDeps } from "../../../src/shared/cli/cli_context_adapter.ts";
import { ConfigError } from "../../../src/shared/config/app_config.ts";
import { InstanceRegistryAdapter } from "../../../src/shared/config/instance_registry_adapter.ts";
import { SessionFileRepository } from "../../../src/domains/identity/session/adapters/session_file_repository.ts";
import { count, one } from "../../support/database_fixture.ts";
import { isolatedHome, writeConfig } from "../../support/home_fixture.ts";
import { launchdJob, OWNER_HOME } from "../../support/launchd_fixture.ts";
import { FakeZaloClient } from "../../support/zalo_client_fake.ts";

const { home } = isolatedHome();
const REPO = path.resolve(import.meta.dirname, "..", "..", "..");
const TOKEN = "t".repeat(43);
const cfgFile = (n: string) => path.join(home, ".config", "zano-relay", "instances", n, "config.yaml");
const dataDirOf = (n: string) => path.join(home, ".local", "share", "zano-relay", "instances", n);

/** A port nothing listens on right now (bind 0, read it, close). */
async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const { port } = s.address() as net.AddressInfo;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

/** CLI deps with several stop handlers (two daemons in one process), a fake launchd and a port table. */
function harness(opts: { busyPorts?: Set<number>; launchd?: Record<string, LaunchdJobState> } = {}) {
  const clients = new Map<string, FakeZaloClient>();
  const out: string[] = [];
  const exits: number[] = [];
  const handlers = new Set<(sig: string) => void>();
  const logins: string[] = [];
  const clientFor = (dataDir: string) => {
    const c = clients.get(dataDir) ?? new FakeZaloClient();
    clients.set(dataDir, c);
    return c;
  };
  const deps: CliDeps = {
    connect: async (paths) => {
      if (!fs.existsSync(paths.sessionFile)) throw new Error("no session");
      logins.push(paths.dataDir);
      return clientFor(paths.dataDir);
    },
    loginQr: async (paths) => {
      SessionFileRepository.saveSession(paths.sessionFile, { imei: `fake-${path.basename(paths.dataDir)}`, userAgent: "UA", cookie: [], fake: true });
      return clientFor(paths.dataDir);
    },
    out: (t) => out.push(t),
    onSignal: (h) => {
      handlers.add(h);
      return () => { handlers.delete(h); };
    },
    exit: (code) => { exits.push(code); },
    sleep: async () => {},
    launchdJobState: async (label) => opts.launchd?.[label] ?? { loaded: false, running: false, pid: null },
    isPortFree: async (_host, port) => !(opts.busyPorts?.has(port) ?? false),
  };
  const run = (...args: string[]) => CliModule.buildProgram(deps).exitOverride().parseAsync(["node", "zano-relay", ...args]);
  const stopAll = () => { for (const h of [...handlers]) h("SIGTERM"); };
  return { deps, out, exits, run, logins, stopAll, handlers };
}

const lastJson = <T>(out: string[]): T => JSON.parse(out.at(-1) ?? "null") as T;

/** Turn HTTP on for an instance (its own port and token), keeping what `instance create` wrote. */
function enableHttp(name: string, port: number): void {
  const doc = YAML.parse(fs.readFileSync(cfgFile(name), "utf8")) as { http: { enabled: boolean; port: number; token: string } };
  doc.http = { ...doc.http, enabled: true, port, token: TOKEN };
  writeConfig(cfgFile(name), YAML.stringify(doc));
}

async function waitForHttp(port: number, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (await fetch(`http://127.0.0.1:${port}/mcp`).then(() => true, () => false)) return;
    if (Date.now() > end) throw new Error(`port ${port} never opened`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const reset = () => {
  fs.rmSync(path.join(home, ".config"), { recursive: true, force: true });
  fs.rmSync(path.join(home, ".local"), { recursive: true, force: true });
};

test("instance create scaffolds config (0600, own port, sending and webhook off) and a marked data dir; no login", async () => {
  reset();
  const h = harness({ busyPorts: new Set([8767]) });
  await h.run("instance", "create", "work");
  assert.match(h.out.at(-1) ?? "", /Đã tạo instance "work"[\s\S]*cổng:\s+8766[\s\S]*npx github:vinhmdev\/zano-relay --instance work web /);
  // next steps in the npx form an npx user can run (no clone, so no make): the page's QR login installs the listener
  assert.match(h.out.at(-1) ?? "", /đăng nhập xong thì trang tự cài và bật tiến trình nghe tin nền cho instance này/);
  assert.match(h.out.at(-1) ?? "", /npx github:vinhmdev\/zano-relay --instance work instance status/);
  assert.doesNotMatch(h.out.at(-1) ?? "", /\bmake\b|NAME=/);
  assert.equal(fs.statSync(cfgFile("work")).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(cfgFile("work"))).mode & 0o777, 0o700);
  assert.equal(fs.statSync(dataDirOf("work")).mode & 0o777, 0o700);
  assert.equal(InstanceRegistryAdapter.readMarker(dataDirOf("work")), "work");
  const doc = YAML.parse(fs.readFileSync(cfgFile("work"), "utf8")) as { data_dir: string; http: { port: number; enabled: boolean }; send: { enabled: boolean }; notify: { webhook_url: string } };
  assert.deepEqual([doc.data_dir, doc.http.port, doc.http.enabled, doc.send.enabled, doc.notify.webhook_url], [dataDirOf("work"), 8766, false, false, ""]);
  assert.equal(h.logins.length, 0);
  assert.equal(fs.existsSync(path.join(dataDirOf("work"), "session.json")), false);

  // next one skips 8766 (configured by work) and 8767 (something listens there)
  await h.run("instance", "create", "home");
  assert.equal((YAML.parse(fs.readFileSync(cfgFile("home"), "utf8")) as { http: { port: number } }).http.port, 8768);

  // refusals: a port another instance has, a busy port, an existing instance, bad and reserved names, the default
  const rejectsConfig = (re: RegExp, ...args: string[]) => assert.rejects(h.run(...args), (e: unknown) => e instanceof ConfigError && re.test(e.message) && CliModule.exitCodeFor(e) === 78, args.join(" "));
  await rejectsConfig(/Cổng 8766 đã được instance "work"/, "instance", "create", "third", "--port", "8766");
  await rejectsConfig(/Cổng 8765 đã được instance "default"/, "instance", "create", "third", "--port", "8765");
  await rejectsConfig(/Cổng 8767 đang có chương trình khác/, "instance", "create", "third", "--port", "8767");
  await rejectsConfig(/đã có cấu hình/, "instance", "create", "work");
  await rejectsConfig(/không hợp lệ/, "instance", "create", "Work");
  await rejectsConfig(/giữ lại/, "instance", "create", "daemon");
  await rejectsConfig(/Instance mặc định đã có sẵn/, "instance", "create", "default");
  assert.equal(fs.existsSync(cfgFile("third")), false);
  // init-config points named instances at `instance create`
  await rejectsConfig(/dùng `npx github:vinhmdev\/zano-relay instance create work` thay cho init-config\.$/, "--instance", "work", "init-config");
  // --force rewrites the config, keeps the port choice explicit
  await h.run("instance", "create", "work", "--port", "8790", "--force");
  assert.match(h.out.at(-1) ?? "", /Đã ghi đè instance "work"/);
});

test("instances lists every instance (default first) with config, data dir, port, launchd label/state and login", async () => {
  reset();
  // fake launchctl: work's own job (its plist points at this HOME), and the owner's live default daemon (another HOME)
  const h = harness({ launchd: { "local.zano-relay.work": launchdJob({ instance: "work", home, pid: 4242 }), "local.zano-relay.daemon": launchdJob({ pid: 81828 }) } });
  await h.run("instance", "create", "work");
  await h.run("--instance", "work", "login");
  await h.run("instances", "--json");
  const all = lastJson<InstanceStatus[]>(h.out);
  assert.deepEqual(all.map((s) => s.name), ["default", "work"]);
  const [def, work] = all;
  assert.deepEqual([def?.configFile, def?.dataDir, def?.launchdLabel, def?.http?.port, def?.isLoggedIn], [
    path.join(home, ".config", "zano-relay", "config.yaml"), path.join(home, ".local", "share", "zano-relay"), "local.zano-relay.daemon", 8765, false,
  ]);
  assert.deepEqual(def?.launchd, { loaded: false, running: false, pid: null }, "the live label of another HOME is not this instance's (QA F1)");
  assert.equal(def?.isLaunchdLabelUsedElsewhere, true);
  assert.equal(work?.isLaunchdLabelUsedElsewhere, false);
  assert.deepEqual([work?.configFile, work?.dataDir, work?.launchdLabel, work?.http?.port, work?.marker], [cfgFile("work"), dataDirOf("work"), "local.zano-relay.work", 8766, "work"]);
  assert.deepEqual(work?.launchd, { loaded: true, running: true, pid: 4242 });
  // the fake client's session is not a real login, and the account is read back from work's own database
  assert.equal(work?.session, "fake");
  assert.equal(work?.account?.zaloUid, new FakeZaloClient().ownId);
  assert.equal(work?.logFile, path.join(home, "Library", "Logs", "zano-relay", "instances", "work", "daemon.log"));
  // no secret ever appears in the listing
  assert.doesNotMatch(h.out.at(-1) ?? "", /token|cookie|imei|webhook_url|https?:/i);
  assert.doesNotMatch(h.out.at(-1) ?? "", /81828|PATH|arguments|environment/, "never the other job's pid or its details");

  await h.run("instances");
  assert.match(h.out.at(-1) ?? "", /^default \(instance mặc định\)[\s\S]*local\.zano-relay\.daemon — chưa cài cho instance này \(nhãn này đang được một bản cài khác dùng: config hoặc thư mục dữ liệu khác, vd\. HOME khác; xem: launchctl print gui\/\$\(id -u\)\/local\.zano-relay\.daemon\. Trang cấu hình không đụng tới job đó\)[\s\S]*\n\nwork\n[\s\S]*local\.zano-relay\.work — đang chạy \(pid 4242\)/);
  assert.doesNotMatch(h.out.at(-1) ?? "", /81828/);
  assert.doesNotMatch(h.out.at(-1) ?? "", /\bmake\b/, "no make advice for an npx user");
  // not installed: the npx page command of that instance, and how the listener gets installed (QR login, or Bật lại)
  const fresh = harness();
  await fresh.run("--instance", "work", "instance", "status");
  assert.match(fresh.out.at(-1) ?? "", /local\.zano-relay\.work — chưa cài \(mở trang cấu hình: npx github:vinhmdev\/zano-relay --instance work web; đăng nhập QR xong thì tiến trình nền tự cài; thẻ Nghe tin mới có nút Bật lại thì bấm nút đó để cài lại\)/);
  assert.doesNotMatch(fresh.out.at(-1) ?? "", /\bmake\b/);
  await fresh.run("instance", "status");
  assert.match(fresh.out.at(-1) ?? "", /local\.zano-relay\.daemon — chưa cài \(mở trang cấu hình: npx github:vinhmdev\/zano-relay web;/);
  await h.run("--instance", "work", "instance", "status");
  assert.match(h.out.at(-1) ?? "", /^work\n {2}config: {4}.*instances\/work\/config\.yaml[\s\S]*cổng 8766 \(tắt\)[\s\S]*log: /);
  assert.equal((await InstanceModule.statusOf("default", { home, launchdJobState: async () => null, isPortFree: async () => true })).launchd, null);
  // a named instance whose label is loaded from another HOME (the same name on the owner's real setup): not its job
  const named = await InstanceModule.statusOf("work", { home, userHome: OWNER_HOME, launchdJobState: async () => launchdJob({ instance: "work", pid: 4244 }), isPortFree: async () => true });
  assert.deepEqual([named.launchd, named.isLaunchdLabelUsedElsewhere], [{ loaded: false, running: false, pid: null }, true]);
  // a loaded label whose arguments cannot be read: unknown, with its own text (never "runs another config")
  const unreadable = await InstanceModule.statusOf("work", { home, userHome: OWNER_HOME, launchdJobState: async () => ({ loaded: true, running: true, pid: 4245 }), isPortFree: async () => true });
  assert.deepEqual([unreadable.launchd, unreadable.isLaunchdLabelUsedElsewhere, unreadable.isLaunchdJobUnreadable], [null, false, true]);
  const u = harness({ launchd: { "local.zano-relay.daemon": { loaded: true, running: true, pid: 4246 } } });
  await u.run("instance", "status");
  assert.match(u.out.at(-1) ?? "", /local\.zano-relay\.daemon — không rõ \(không đọc được nhãn local\.zano-relay\.daemon chạy config nào: launchctl print lỗi hoặc thiếu tham số; xem: launchctl print gui\/\$\(id -u\)\/local\.zano-relay\.daemon\)/);
  assert.doesNotMatch(u.out.at(-1) ?? "", /4246|config hoặc thư mục dữ liệu khác|mở trang cấu hình|Bật lại|\bmake\b/, "no install advice for a job it cannot read");
  // QA 51b7e43 finding 3: launchctl print failing for another reason than 113 (not found) is unknown, never "chưa cài"
  for (const code of [5, 1, 124]) {
    const failed = await InstanceModule.statusOf("default", { home, launchdJobState: (label) => LaunchdAdapter.jobState(label, async () => ({ code, stdout: "" }), "darwin", 501), isPortFree: async () => true });
    assert.deepEqual([failed.launchd, failed.isLaunchdJobUnreadable, failed.isLaunchdLabelUsedElsewhere], [null, true, false], `exit ${code}`);
  }
  const notFound = await InstanceModule.statusOf("default", { home, launchdJobState: (label) => LaunchdAdapter.jobState(label, async () => ({ code: 113, stdout: "" }), "darwin", 501), isPortFree: async () => true });
  assert.deepEqual([notFound.launchd, notFound.isLaunchdJobUnreadable], [{ loaded: false, running: false, pid: null }, false]);
});

test("instances / instance status read a database that nobody has open without leaving -wal / -shm behind", async () => {
  reset();
  const h = harness();
  await h.run("instance", "create", "quiet");
  await h.run("--instance", "quiet", "login");
  await h.run("--instance", "quiet", "stats", "--json"); // creates and migrates the database, then closes it
  const db = path.join(dataDirOf("quiet"), "zano-relay.db");
  const leftovers = () => ["-wal", "-shm"].filter((suffix) => fs.existsSync(`${db}${suffix}`));
  assert.deepEqual(leftovers(), [], "a clean close removes them");
  await h.run("instances", "--json");
  await h.run("--instance", "quiet", "instance", "status", "--json");
  assert.deepEqual(leftovers(), []);
  const uid = lastJson<InstanceStatus>(h.out).account?.zaloUid;
  assert.ok(uid, "the account is read from the file alone");
  // while a process has it open, the look goes through the files already there and still reads it
  const rw = DatabaseAdapter.openDatabase(db);
  try {
    rw.exec("UPDATE accounts SET display_name = 'Q'");
    await h.run("--instance", "quiet", "instance", "status", "--json");
    assert.deepEqual(lastJson<InstanceStatus>(h.out).account, { zaloUid: uid, name: "Q" });
  } finally {
    rw.close();
  }
  assert.deepEqual(leftovers(), []);
});

test("two instances run side by side: separate databases, sessions, listener leases, markers and HTTP ports", async () => {
  reset();
  const h = harness();
  await h.run("instance", "create", "alpha");
  await h.run("instance", "create", "beta");
  const [pa, pb] = [await freePort(), await freePort()];
  enableHttp("alpha", pa);
  enableHttp("beta", pb);
  await h.run("--instance", "alpha", "login");
  await h.run("--instance", "beta", "login");
  const da = h.run("--instance", "alpha", "daemon");
  const db = h.run("--instance", "beta", "daemon");
  try {
    await Promise.all([waitForHttp(pa), waitForHttp(pb)]);
    for (const [name, port] of [["alpha", pa], ["beta", pb]] as const) {
      const res = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_sync_status", arguments: {} } }) });
      assert.equal(res.status, 200, name);
    }
    // each daemon holds the listener lease in its own database
    for (const name of ["alpha", "beta"]) {
      const file = path.join(dataDirOf(name), "zano-relay.db");
      const ro = DatabaseAdapter.openReadOnlyDatabase(file);
      try {
        assert.equal(count(ro, "listener_leases"), 1, name);
        assert.equal(one<{ holder_kind: string }>(ro, "SELECT holder_kind FROM listener_leases").holder_kind, "daemon");
      } finally {
        ro.close();
      }
      assert.equal(InstanceRegistryAdapter.readMarker(dataDirOf(name)), name);
      assert.equal((JSON.parse(fs.readFileSync(path.join(dataDirOf(name), "session.json"), "utf8")) as { imei: string }).imei, `fake-${name}`);
    }
    assert.deepEqual([...new Set(h.logins)].sort(), [dataDirOf("alpha"), dataDirOf("beta")]);
    // nothing landed in the default instance's data dir
    assert.equal(fs.existsSync(path.join(home, ".local", "share", "zano-relay", "zano-relay.db")), false);

    // a third instance configured on alpha's port: config cannot tell which one is right, so the running alpha keeps
    // the port and gamma is refused by the bind check, before any login (exit 1)
    await h.run("instance", "create", "gamma");
    enableHttp("gamma", pa);
    await h.run("--instance", "gamma", "login");
    const loginsBefore = h.logins.length;
    await assert.rejects(h.run("--instance", "gamma", "daemon"), (e: unknown) => e instanceof HttpPortInUseError && CliModule.exitCodeFor(e) === 1 && new RegExp(`Cổng HTTP ${pa}`).test(e.message));
    // …and a port taken by something that is not an instance is refused by the bind check, also before the login (exit 1)
    const blocker = net.createServer();
    const pc = await new Promise<number>((r) => blocker.listen(0, "127.0.0.1", () => r((blocker.address() as net.AddressInfo).port)));
    try {
      enableHttp("gamma", pc);
      await assert.rejects(h.run("--instance", "gamma", "daemon"), (e: unknown) => e instanceof HttpPortInUseError && CliModule.exitCodeFor(e) === 1 && new RegExp(`Cổng HTTP ${pc}`).test(e.message));
      await assert.rejects(h.run("--instance", "gamma", "mcp", "--http"), HttpPortInUseError);
    } finally {
      await new Promise<void>((r) => blocker.close(() => r()));
    }
    assert.equal(h.logins.length, loginsBefore, "no Zalo login for a refused instance");
  } finally {
    h.stopAll();
    await Promise.all([da, db]);
  }
  assert.deepEqual(h.exits, [0, 0]);
});

test("two instances never share a data dir: config-level check, then the marker, with clear errors", async () => {
  reset();
  const h = harness();
  await h.run("instance", "create", "alpha");
  await h.run("--instance", "alpha", "login");
  // beta's config points at alpha's data dir
  await h.run("instance", "create", "beta");
  writeConfig(cfgFile("beta"), `data_dir: ${JSON.stringify(dataDirOf("alpha"))}\nhttp:\n  port: 8799\n`);
  await assert.rejects(h.run("--instance", "beta", "stats"), (e: unknown) => e instanceof ConfigError && /instance "alpha" cũng dùng thư mục dữ liệu/.test(e.message));
  // …while alpha, whose marker owns that dir, keeps working (QA F1: a typo in beta must not stop alpha's daemon)
  const outBefore = h.out.length;
  await h.run("--instance", "alpha", "stats");
  assert.ok(h.out.length > outBefore, "alpha stats printed");
  // and a port held only in config by an instance with HTTP off blocks nobody
  writeConfig(cfgFile("beta"), "http:\n  enabled: false\n  port: 8830\n");
  enableHttp("alpha", 8830);
  const alpha = InstanceRegistryAdapter.loadInstance("alpha", home).config;
  assert.ok(alpha);
  assert.deepEqual(InstanceRegistryAdapter.findClashes(alpha, { servesHttp: true, home }), []);
  // a flag cannot sneak around it either
  writeConfig(cfgFile("beta"), "http:\n  port: 8799\n");
  await assert.rejects(h.run("--instance", "beta", "--data-dir", dataDirOf("alpha"), "stats"), (e: unknown) => e instanceof ConfigError && /instance "alpha" cũng dùng thư mục dữ liệu/.test(e.message));
  // nor can the default instance take a named instance's data dir: it only warns about the config, the marker refuses
  await assert.rejects(h.run("--data-dir", dataDirOf("alpha"), "stats"), (e: unknown) => e instanceof ConfigError && /thuộc instance "alpha"/.test(e.message));
  // the marker alone also stops a named instance whose own config is fine, on a dir no config names
  const loose = path.join(home, "elsewhere");
  InstanceRegistryAdapter.claimDataDir({ name: "alpha", isDefault: false }, loose);
  await assert.rejects(h.run("--instance", "beta", "--data-dir", loose, "stats"), (e: unknown) => e instanceof ConfigError && /thuộc instance "alpha"/.test(e.message));
  // and a named instance never takes the default instance's existing data (config-level), nor any unmarked data (marker)
  await h.run("login");
  await assert.rejects(h.run("--instance", "beta", "--data-dir", path.join(home, ".local", "share", "zano-relay"), "stats"), /instance "default" cũng dùng thư mục dữ liệu/);
  const handmade = path.join(home, "handmade");
  fs.mkdirSync(handmade);
  fs.writeFileSync(path.join(handmade, "zano-relay.db"), "");
  await assert.rejects(h.run("--instance", "beta", "--data-dir", handmade, "stats"), /không có instance\.json/);
  assert.equal(fs.existsSync(path.join(home, ".local", "share", "zano-relay", "instance.json")), false, "the default data dir gets no marker");
});

test("an instance that was never created is refused by every command (typo, stray env) and nothing gets created", async () => {
  reset();
  const h = harness();
  await h.run("instance", "create", "cong-viec");
  const missing = (e: unknown) => e instanceof ConfigError && /Instance "cong-vec" chưa có/.test(e.message) && /Tạo bằng: npx github:vinhmdev\/zano-relay instance create cong-vec; xem các instance đang có: npx github:vinhmdev\/zano-relay instances\./.test(e.message) && !/\bmake\b/.test(e.message);
  for (const cmd of [["stats"], ["login"], ["daemon"]]) {
    await assert.rejects(h.run("--instance", "cong-vec", ...cmd), missing, cmd.join(" "));
  }
  // `instance status` does not describe an instance that is not there (QA D1), with or without --json
  for (const json of [[], ["--json"]]) {
    const outBefore = h.out.length;
    await assert.rejects(h.run("--instance", "cong-vec", "instance", "status", ...json),
      (e: unknown) => missing(e) && CliModule.exitCodeFor(e) === 78);
    assert.equal(h.out.length, outBefore, "nothing printed");
  }
  await h.run("--instance", "cong-viec", "instance", "status");
  await h.run("instance", "status");
  // the env var is refused the same way
  process.env["ZANO_RELAY_INSTANCE"] = "cong-vec";
  try {
    await assert.rejects(h.run("stats"), missing);
  } finally {
    delete process.env["ZANO_RELAY_INSTANCE"];
  }
  assert.equal(fs.existsSync(dataDirOf("cong-vec")), false, "no data dir, no marker");
  assert.equal(fs.existsSync(path.dirname(cfgFile("cong-vec"))), false, "no config folder");
  assert.deepEqual(h.logins, []);
  await h.run("instances", "--json");
  assert.deepEqual((JSON.parse(h.out.at(-1) ?? "[]") as InstanceStatus[]).map((s) => s.name), ["default", "cong-viec"]);
  // the created instance and an explicit --config are unaffected
  await h.run("--instance", "cong-viec", "stats");
  const adhoc = writeConfig(path.join(home, "adhoc.yaml"), `data_dir: ${JSON.stringify(path.join(home, "adhoc-data"))}\nhttp:\n  port: 8798\n`);
  await h.run("--instance", "adhoc", "--config", adhoc, "stats");
});

test("QA D2/D3: a named instance with its data or media dir inside another instance's is refused (78); the owner keeps running", async () => {
  reset();
  const h = harness();
  await h.run("instance", "create", "qa1");
  await h.run("instance", "create", "qa2");
  const qa2Port = (YAML.parse(fs.readFileSync(cfgFile("qa2"), "utf8")) as { http: { port: number } }).http.port;
  const refused = (e: unknown) => e instanceof ConfigError && CliModule.exitCodeFor(e) === 78 && /Instance "qa2" trùng/.test(e.message) && e.message.includes(cfgFile("qa2"));
  const cases = [
    `data_dir: ${JSON.stringify(path.join(dataDirOf("qa1"), "media"))}`, // D2
    `data_dir: ${JSON.stringify(path.join(dataDirOf("qa1"), "sub"))}`, // D3
    `media:\n  dir: ${JSON.stringify(path.join(dataDirOf("qa1"), "other"))}`, // D3
  ];
  for (const line of cases) {
    writeConfig(cfgFile("qa2"), `${line}\nhttp:\n  port: ${qa2Port}\n`);
    await assert.rejects(h.run("--instance", "qa2", "stats"), refused, line);
    const outBefore = h.out.length;
    await h.run("--instance", "qa1", "stats");
    assert.ok(h.out.length > outBefore, `qa1 still runs: ${line}`);
  }
  // nothing of qa2's landed inside qa1's folders
  for (const sub of ["media", "sub", "other"]) {
    for (const f of ["instance.json", "zano-relay.db", "session.json"]) {
      assert.equal(fs.existsSync(path.join(dataDirOf("qa1"), sub, f)), false, `${sub}/${f}`);
    }
  }
});

/** `make -s -n …` with HOME isolated and $ZANO_RELAY_INSTANCE set only when `instanceEnv` is given. */
function makeDryRun(args: string[], instanceEnv?: string) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env["ZANO_RELAY_INSTANCE"];
  if (instanceEnv !== undefined) env["ZANO_RELAY_INSTANCE"] = instanceEnv;
  return spawnSync("make", ["-s", "-n", ...args, `HOME=${home}`], { cwd: REPO, encoding: "utf8", env });
}

test("make: no NAME = the default's launchd label, template, plist and log paths; NAME=x gets its own; bad names stop make", () => {
  const make = (...args: string[]) => makeDryRun(args);
  const def = make("daemon-install", "daemon-uninstall");
  assert.equal(def.status, 0, def.stderr);
  assert.match(def.stdout, /docs\/launchd\/local\.zano-relay\.daemon\.plist > dist\/local\.zano-relay\.daemon\.plist/);
  assert.match(def.stdout, /launchctl bootstrap gui\/\$\(id -u\) ".*\/Library\/LaunchAgents\/local\.zano-relay\.daemon\.plist"/);
  assert.match(def.stdout, new RegExp(`${home}/Library/Logs/zano-relay/daemon\\.log`));
  assert.doesNotMatch(def.stdout, /--instance|@LABEL@|instances\//);

  const named = make("daemon-install", "NAME=qa1");
  assert.equal(named.status, 0, named.stderr);
  assert.match(named.stdout, /docs\/launchd\/local\.zano-relay\.instance\.plist > dist\/local\.zano-relay\.qa1\.plist/);
  assert.match(named.stdout, /s\|@LABEL@\|local\.zano-relay\.qa1\|g/);
  assert.match(named.stdout, /LaunchAgents\/local\.zano-relay\.qa1\.plist/);
  assert.match(named.stdout, new RegExp(`${home}/Library/Logs/zano-relay/instances/qa1/daemon\\.log`));
  assert.match(named.stdout, /instances\/qa1\/config\.yaml.*make instance-create NAME=qa1/);

  assert.match(make("stats", "NAME=qa1").stdout, /dist\/cli\.js --instance qa1 stats/);
  assert.match(make("stats").stdout, /dist\/cli\.js stats/);
  assert.match(make("stats", "NAME=default").stdout, /dist\/cli\.js stats/);
  assert.match(make("status", "NAME=qa1").stdout, /--instance qa1 instance status/);
  assert.match(make("instance-create", "NAME=qa1", "PORT=8801").stdout, /instance create qa1 --port 8801/);
  for (const bad of ["NAME=Bad", "NAME=a;b", "NAME=daemon"]) {
    const r = make("stats", bad);
    assert.notEqual(r.status, 0, bad);
    assert.match(r.stderr, /không hợp lệ|giữ lại/, bad);
  }
});

test("make: $ZANO_RELAY_INSTANCE selects the instance like NAME= for launchd and CLI alike; NAME and env that differ stop make", () => {
  const uninstall = (env: string | undefined, ...args: string[]) => makeDryRun(["daemon-uninstall", "stats", ...args], env);
  // env only: the launchd label, the plist and the CLI all name `work`; the live default job is never touched
  const envOnly = uninstall("work");
  assert.equal(envOnly.status, 0, envOnly.stderr);
  assert.match(envOnly.stdout, /launchctl bootout gui\/\$\(id -u\)\/local\.zano-relay\.work;/);
  assert.match(envOnly.stdout, /rm -f ".*\/LaunchAgents\/local\.zano-relay\.work\.plist"/);
  assert.match(envOnly.stdout, /dist\/cli\.js --instance work stats/);
  assert.doesNotMatch(envOnly.stdout, /local\.zano-relay\.daemon/);
  // NAME only, and both set to the same name: identical commands
  const nameOnly = uninstall(undefined, "NAME=work");
  assert.equal(nameOnly.status, 0, nameOnly.stderr);
  assert.equal(uninstall("work", "NAME=work").stdout, nameOnly.stdout);
  assert.equal(envOnly.stdout, nameOnly.stdout);
  // both set and different: make stops before any recipe
  const differ = uninstall("work", "NAME=home");
  assert.notEqual(differ.status, 0);
  assert.equal(differ.stdout, "");
  assert.match(differ.stderr, /NAME=home khác \$ZANO_RELAY_INSTANCE=work/);
  // env `default` or empty = the default instance, exactly as with nothing set
  assert.equal(uninstall("default").stdout, uninstall(undefined).stdout);
  assert.equal(uninstall("").stdout, uninstall(undefined).stdout);
  assert.match(uninstall(undefined).stdout, /local\.zano-relay\.daemon\.plist"/);
  // the env goes through the same validation as NAME
  for (const bad of ["Bad", "a;b", "$(shell touch x)", "daemon"]) {
    const r = uninstall(bad);
    assert.notEqual(r.status, 0, bad);
    assert.match(r.stderr, /\$ZANO_RELAY_INSTANCE(=daemon)? (không hợp lệ|được giữ lại)/, bad);
  }
  // recipes never see the env, so a CLI call inside a recipe cannot pick another instance than the label
  const probe = path.join(home, "probe.mk");
  fs.writeFileSync(probe, `include ${path.join(REPO, "Makefile")}\nprobe: ; @echo "env=[$$ZANO_RELAY_INSTANCE] instance=[$(INSTANCE)]"\n`);
  const env: NodeJS.ProcessEnv = { ...process.env, ZANO_RELAY_INSTANCE: "work" };
  const r = spawnSync("make", ["-s", "-f", probe, "probe", `HOME=${home}`], { cwd: REPO, encoding: "utf8", env });
  assert.equal(r.stdout.trim(), "env=[] instance=[work]", r.stderr);
});

test("make: PORT is checked against the same range and message as the CLI (1024–65535)", () => {
  for (const ok of ["1024", "8766", "65535"]) {
    const r = makeDryRun(["instance-create", "NAME=qa1", `PORT=${ok}`]);
    assert.equal(r.status, 0, `${ok}: ${r.stderr}`);
    assert.match(r.stdout, new RegExp(`instance create qa1 --port ${ok}`));
  }
  for (const bad of ["80", "1023", "65536", "99999", "123456", "80a", "abc", "8766;x"]) {
    const r = makeDryRun(["instance-create", "NAME=qa1", `PORT=${bad}`]);
    assert.notEqual(r.status, 0, bad);
    assert.match(r.stderr, new RegExp(`Cổng HTTP phải trong khoảng 1024–65535 \\(đang là PORT=${bad.replace(/[;]/g, "\\$&")}\\)`), bad);
  }
});

test("the default launchd template is still today's: label local.zano-relay.daemon, `daemon --launchd`, no instance flag", () => {
  const plist = fs.readFileSync(path.join(REPO, "docs", "launchd", "local.zano-relay.daemon.plist"), "utf8");
  assert.match(plist, /<key>Label<\/key>\s*<string>local\.zano-relay\.daemon<\/string>/);
  assert.match(plist, /<string>@CLI_JS@<\/string>\s*<string>daemon<\/string>\s*<string>--launchd<\/string>\s*<\/array>/);
  assert.doesNotMatch(plist, /--instance|@LABEL@|@INSTANCE@/);
  const named = fs.readFileSync(path.join(REPO, "docs", "launchd", "local.zano-relay.instance.plist"), "utf8");
  assert.match(named, /<string>@CLI_JS@<\/string>\s*<string>--instance<\/string>\s*<string>@INSTANCE@<\/string>\s*<string>daemon<\/string>\s*<string>--launchd<\/string>/);
  assert.match(named, /<key>Label<\/key>\s*<string>@LABEL@<\/string>/);
});
