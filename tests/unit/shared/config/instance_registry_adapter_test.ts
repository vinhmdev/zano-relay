import { spawn } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { AppConfig, ConfigError } from "../../../../src/shared/config/app_config.ts";
import { InstanceRegistryAdapter } from "../../../../src/shared/config/instance_registry_adapter.ts";
import { tempDir } from "../../../support/database_fixture.ts";
import { isolatedHome, writeConfig } from "../../../support/home_fixture.ts";

const { home } = isolatedHome();
const { claimDataDir, readMarker, markerFile, knownInstanceNames, findClashes, assertNoClash } = InstanceRegistryAdapter;
const load = (instance: string) => AppConfig.loadAppConfig({ instance }, { env: {}, home, cwd: home });
const named = (name: string) => ({ name, isDefault: false });
const DEFAULT = { name: "default", isDefault: true };

test("the default instance claims nothing: no marker is written into its data dir (no new file in today's setup)", () => {
  const { dir, cleanup } = tempDir();
  try {
    fs.writeFileSync(path.join(dir, "zano-relay.db"), "");
    claimDataDir(DEFAULT, dir);
    assert.equal(fs.existsSync(markerFile(dir)), false);
    assert.equal(readMarker(dir), null);
  } finally {
    cleanup();
  }
});

test("a named instance claims an empty or missing data dir: 0700 dir, 0600 instance.json naming it; again is a no-op", () => {
  const { dir, cleanup } = tempDir();
  try {
    const data = path.join(dir, "work");
    claimDataDir(named("work"), data);
    assert.equal(readMarker(data), "work");
    assert.equal((fs.statSync(data).mode & 0o777).toString(8), "700");
    assert.equal((fs.statSync(markerFile(data)).mode & 0o777).toString(8), "600");
    claimDataDir(named("work"), data);
    assert.equal(readMarker(data), "work");
  } finally {
    cleanup();
  }
});

test("one data dir, one instance: another instance's marker is refused, for named and default alike", () => {
  const { dir, cleanup } = tempDir();
  try {
    claimDataDir(named("work"), dir);
    assert.throws(() => claimDataDir(named("home"), dir), (e: unknown) => e instanceof ConfigError && /thuộc instance "work"/.test(e.message) && /"home"/.test(e.message));
    assert.throws(() => claimDataDir(DEFAULT, dir), (e: unknown) => e instanceof ConfigError && /thuộc instance "work"/.test(e.message));
  } finally {
    cleanup();
  }
});

test("a named instance refuses a data dir that already holds a database or session without a marker (the default instance's)", () => {
  for (const file of ["zano-relay.db", "session.json"]) {
    const { dir, cleanup } = tempDir();
    try {
      fs.writeFileSync(path.join(dir, file), "");
      assert.throws(() => claimDataDir(named("work"), dir), (e: unknown) => e instanceof ConfigError && /không có instance\.json/.test(e.message), file);
      assert.equal(fs.existsSync(markerFile(dir)), false, "nothing written into someone else's data dir");
    } finally {
      cleanup();
    }
  }
});

test("a broken marker is a config error, not silently replaced", () => {
  const { dir, cleanup } = tempDir();
  try {
    fs.writeFileSync(markerFile(dir), "{oops");
    assert.throws(() => claimDataDir(named("work"), dir), ConfigError);
    fs.writeFileSync(markerFile(dir), "{}");
    assert.throws(() => claimDataDir(named("work"), dir), /thiếu trường "instance"/);
  } finally {
    cleanup();
  }
});

test("known instances: default first, then names with a config folder or a data dir; junk folders ignored", () => {
  const cfg = path.join(home, ".config", "zano-relay", "instances");
  const data = path.join(home, ".local", "share", "zano-relay", "instances");
  fs.mkdirSync(path.join(cfg, "zeta"), { recursive: true });
  fs.mkdirSync(path.join(cfg, "alpha"), { recursive: true });
  fs.mkdirSync(path.join(data, "beta"), { recursive: true });
  fs.mkdirSync(path.join(cfg, "Bad_Name"), { recursive: true });
  fs.mkdirSync(path.join(cfg, "default"), { recursive: true });
  try {
    assert.deepEqual(knownInstanceNames(home), ["default", "alpha", "beta", "zeta"]);
  } finally {
    fs.rmSync(path.join(home, ".config", "zano-relay", "instances"), { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  }
});

const cfgOf = (n: string) => path.join(home, ".config", "zano-relay", "instances", n, "config.yaml");
const dataOf = (n: string) => path.join(home, ".local", "share", "zano-relay", "instances", n);
const DEFAULT_DATA = path.join(home, ".local", "share", "zano-relay");
const DEFAULT_CONFIG = path.join(home, ".config", "zano-relay", "config.yaml");
const httpOn = (port: number) => `http:\n  enabled: true\n  port: ${port}\n  token: "${"t".repeat(43)}"\n`;
const check = (c: ReturnType<typeof load>, servesHttp = true) => {
  const warnings: string[] = [];
  assertNoClash(c, { servesHttp, home, warn: (m) => warnings.push(m) });
  return warnings.join("\n");
};
const cleanInstances = () => {
  fs.rmSync(path.join(home, ".config", "zano-relay"), { recursive: true, force: true });
  fs.rmSync(path.join(home, ".local", "share", "zano-relay"), { recursive: true, force: true });
};

test("data dir clash: the instance its marker names keeps working with a warning; the one pointing into it is refused", () => {
  writeConfig(cfgOf("work"), "http:\n  port: 8770\n");
  claimDataDir(named("work"), dataOf("work"));
  writeConfig(cfgOf("copy"), `data_dir: ${JSON.stringify(dataOf("work"))}\nhttp:\n  port: 8771\n`);
  // a broken config elsewhere never blocks anyone
  writeConfig(cfgOf("broken"), "nope: [");
  try {
    assert.deepEqual(findClashes(load("copy"), { servesHttp: false, home }).map((c) => `${c.other}:${c.kind}:${c.refuse}`), ["work:data_dir:true"]);
    // the owner: a warning that names the intruder's config file, never its own
    const w = check(load("work"));
    assert.match(w, /^Instance "work": instance "copy" cũng trỏ vào thư mục dữ liệu .* và sẽ bị từ chối; sửa data_dir trong .*instances\/copy\/config\.yaml/);
    assert.doesNotMatch(w, /instances\/work\/config\.yaml/);
    // the intruder: refused, pointed at its own config file
    assert.throws(() => check(load("copy")),
      (e: unknown) => e instanceof ConfigError && /Instance "copy" trùng/.test(e.message) && /instance "work" cũng dùng thư mục dữ liệu/.test(e.message) && /instances\/copy\/config\.yaml/.test(e.message));
    // the default instance's data dir has no marker and is the default's: the named intruder is refused, the default warns
    writeConfig(cfgOf("intruder"), `data_dir: ${JSON.stringify(DEFAULT_DATA)}\nhttp:\n  port: 8772\n`);
    assert.throws(() => check(load("intruder")), /instance "default" cũng dùng thư mục dữ liệu/);
    assert.match(check(load("default")), /Instance mặc định: instance "intruder" cũng trỏ vào thư mục dữ liệu .*instances\/intruder\/config\.yaml/);
    // that folder holds every named instance's tree (ADR-0006), so named instances are warned about the intruder too
    writeConfig(cfgOf("other"), "http:\n  port: 8773\n");
    assert.match(check(load("other")), /instance "intruder" để thư mục dữ liệu .* nằm trong hoặc chứa thư mục dữ liệu .*instances\/other của instance này và sẽ bị từ chối/);
    // a clean instance sees nothing, the standard nesting of instances/ in the default's data dir included
    fs.rmSync(path.dirname(cfgOf("intruder")), { recursive: true, force: true });
    assert.equal(check(load("other")), "");
    assert.equal(check(load("default")).includes("other"), false);
  } finally {
    cleanInstances();
  }
});

test("port clash: only instances with HTTP enabled count; it is a warning naming the other's config file, the bind check decides", () => {
  writeConfig(cfgOf("work"), httpOn(8770));
  writeConfig(cfgOf("off"), "http:\n  enabled: false\n  port: 8770\n");
  try {
    // an instance with HTTP off never blocks or warns anyone, and is not checked unless it serves HTTP itself
    assert.deepEqual(findClashes(load("work"), { servesHttp: true, home }), []);
    assert.deepEqual(findClashes(load("off"), { servesHttp: false, home }), []);
    // `off` serving HTTP (mcp --http) on work's port: a warning, not a refusal; whoever binds first runs
    assert.match(check(load("off")), /^Instance "off": instance "work" cũng bật HTTP trên cổng 8770; .* Đổi http\.port trong .*instances\/work\/config\.yaml/);
    // both enabled on one port: both warned, neither refused at config level
    writeConfig(cfgOf("twin"), httpOn(8770));
    assert.match(check(load("work")), /instance "twin" cũng bật HTTP trên cổng 8770/);
    assert.match(check(load("twin")), /instance "work" cũng bật HTTP trên cổng 8770/);
    // the default instance's warning points only at the other instance's config file (by path), not its own, and says
    // the other one is refused (the default keeps its port), not "whoever binds first"
    writeConfig(cfgOf("lazy"), httpOn(8765));
    const w = check(load("default"));
    assert.match(w, new RegExp(`^Instance mặc định: instance "lazy" cũng bật HTTP trên cổng 8765 và sẽ bị từ chối \\(instance mặc định giữ cổng này\\); đổi http\\.port trong ${cfgOf("lazy").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.$`, "m"));
    assert.doesNotMatch(w, /mở cổng trước/);
    assert.equal(w.includes(DEFAULT_CONFIG), false);
  } finally {
    cleanInstances();
  }
});

test("port clash with the default instance: a named instance on the default's HTTP port is refused and told to move; the default warns", () => {
  writeConfig(DEFAULT_CONFIG, httpOn(8765));
  writeConfig(cfgOf("x"), httpOn(8765));
  writeConfig(cfgOf("y"), httpOn(8770));
  writeConfig(cfgOf("z"), httpOn(8770));
  try {
    // the named instance is refused at config level (exit 78), pointed at its own config, never at the default's
    assert.throws(() => check(load("x")), (e: unknown) => e instanceof ConfigError
      && /instance mặc định cũng bật HTTP trên cổng 8765 và được giữ cổng đó; đổi http\.port của instance này/.test(e.message)
      && e.message.includes(cfgOf("x")) && !e.message.includes(DEFAULT_CONFIG));
    // the default keeps its port and only warns, naming the named instance's config file (not its own)
    const w = check(load("default"));
    assert.match(w, /^Instance mặc định: instance "x" cũng bật HTTP trên cổng 8765/);
    assert.ok(w.includes(cfgOf("x")) && !w.includes(DEFAULT_CONFIG), w);
    // two named instances on one port: both still only warn, the bind check decides
    assert.match(check(load("y")), /instance "z" cũng bật HTTP trên cổng 8770/);
    assert.match(check(load("z")), /instance "y" cũng bật HTTP trên cổng 8770/);
    // with the default's HTTP off, its port blocks nobody
    writeConfig(DEFAULT_CONFIG, "http:\n  enabled: false\n  port: 8765\n");
    assert.equal(check(load("x")), "");
  } finally {
    fs.rmSync(DEFAULT_CONFIG, { force: true });
    cleanInstances();
  }
});

test("nested folders: a data dir inside or around another instance's data or media dir is refused; the owner or the default warns", () => {
  const refusedFor = (who: string, pattern: RegExp) => (e: unknown) =>
    e instanceof ConfigError && new RegExp(`Instance "${who}" trùng`).test(e.message) && pattern.test(e.message) && e.message.includes(cfgOf(who));
  // x data_dir inside the default instance's media dir
  writeConfig(cfgOf("x"), `data_dir: ${JSON.stringify(path.join(DEFAULT_DATA, "media"))}\nhttp:\n  port: 8771\n`);
  // D2: qa2 data_dir = qa1's media dir
  writeConfig(cfgOf("qa1"), "http:\n  port: 8772\n");
  writeConfig(cfgOf("qa2"), `data_dir: ${JSON.stringify(path.join(dataOf("qa1"), "media"))}\nhttp:\n  port: 8773\n`);
  try {
    assert.throws(() => check(load("x")), refusedFor("x", /thư mục dữ liệu .*zano-relay\/media của instance này nằm trong hoặc chứa thư mục dữ liệu .* của instance "default"/));
    assert.match(check(load("default")), /Instance mặc định: instance "x" để thư mục dữ liệu .* và sẽ bị từ chối; sửa data_dir trong .*instances\/x\/config\.yaml/);
    assert.throws(() => check(load("qa2")), refusedFor("qa2", /của instance "qa1"/));
    const w1 = check(load("qa1"));
    assert.match(w1, /^Instance "qa1": instance "qa2" để thư mục dữ liệu .*qa1\/media .* và sẽ bị từ chối; sửa data_dir trong .*instances\/qa2\/config\.yaml/);
    assert.doesNotMatch(w1, /instance "qa1" .*sẽ bị từ chối/, "a warning never claims the wrong instance will be refused");
    // D3: qa2 data_dir inside qa1's data dir
    writeConfig(cfgOf("qa2"), `data_dir: ${JSON.stringify(path.join(dataOf("qa1"), "sub"))}\nhttp:\n  port: 8773\n`);
    assert.throws(() => check(load("qa2")), refusedFor("qa2", /thư mục dữ liệu .*qa1\/sub của instance này nằm trong hoặc chứa thư mục dữ liệu .*qa1 của instance "qa1"/));
    assert.match(check(load("qa1")), /instance "qa2" để thư mục dữ liệu .*qa1\/sub nằm trong hoặc chứa thư mục dữ liệu .* và sẽ bị từ chối/);
    // D3: qa2 media.dir inside qa1's data dir (qa2's own data dir is fine)
    writeConfig(cfgOf("qa2"), `media:\n  dir: ${JSON.stringify(path.join(dataOf("qa1"), "other"))}\nhttp:\n  port: 8773\n`);
    assert.throws(() => check(load("qa2")), refusedFor("qa2", /thư mục media .*qa1\/other của instance này nằm trong hoặc chứa thư mục dữ liệu/));
    assert.match(check(load("qa1")), /instance "qa2" để thư mục media .*qa1\/other .* và sẽ bị từ chối; sửa media\.dir trong .*instances\/qa2\/config\.yaml/);
    // a data dir that contains another instance's data dir is refused too
    writeConfig(cfgOf("qa2"), `data_dir: ${JSON.stringify(path.dirname(dataOf("qa1")))}\nhttp:\n  port: 8773\n`);
    assert.throws(() => check(load("qa2")), refusedFor("qa2", /nằm trong hoặc chứa thư mục dữ liệu .*instances\/qa1 của instance "qa1"/));
    // instances in their standard places never clash
    fs.rmSync(cfgOf("x"));
    writeConfig(cfgOf("qa2"), "http:\n  port: 8773\n");
    for (const n of ["default", "qa1", "qa2"]) assert.equal(check(load(n)), "", n);
  } finally {
    cleanInstances();
  }
});

test("E1: two hand-set data dirs, one inside the other: the instance whose marker is in the outer folder keeps running, the nested one is refused", () => {
  const outer = path.join(home, "hand", "outer");
  const inner = path.join(outer, "inner");
  writeConfig(cfgOf("big"), `data_dir: ${JSON.stringify(outer)}\nhttp:\n  port: 8780\n`);
  writeConfig(cfgOf("small"), `data_dir: ${JSON.stringify(inner)}\nhttp:\n  port: 8781\n`);
  try {
    // no marker in the outer folder yet: nobody can tell, both are refused (as before)
    assert.throws(() => check(load("big")), /Instance "big" trùng/);
    assert.throws(() => check(load("small")), /Instance "small" trùng/);
    // the outer instance's marker decides: it warns, naming the nested one's config; the nested one is refused
    claimDataDir(named("big"), outer);
    const w = check(load("big"));
    assert.match(w, /^Instance "big": instance "small" để thư mục dữ liệu .*outer\/inner nằm trong hoặc chứa thư mục dữ liệu .*outer của instance này và sẽ bị từ chối; sửa data_dir trong .*instances\/small\/config\.yaml\.$/);
    assert.throws(() => check(load("small")), (e: unknown) => e instanceof ConfigError && /Instance "small" trùng/.test(e.message) && e.message.includes(cfgOf("small")));
    // a marker naming someone else does not make the outer instance the owner
    fs.writeFileSync(markerFile(outer), JSON.stringify({ instance: "small" }));
    assert.throws(() => check(load("big")), /Instance "big" trùng/);
  } finally {
    fs.rmSync(path.join(home, "hand"), { recursive: true, force: true });
    cleanInstances();
  }
});

test("E2: the default's data dir inside a named instance's marked data dir: the default is the misplaced one, it warns about its own config", () => {
  writeConfig(cfgOf("qa1"), "http:\n  port: 8782\n");
  claimDataDir(named("qa1"), dataOf("qa1"));
  writeConfig(DEFAULT_CONFIG, `data_dir: ${JSON.stringify(path.join(dataOf("qa1"), "sub"))}\n`);
  try {
    // the default is never refused, and its warning points at its own config file, not at qa1's
    const w = check(load("default"));
    assert.match(w, /^Instance mặc định: thư mục dữ liệu .*instances\/qa1\/sub của instance này nằm trong hoặc chứa thư mục dữ liệu .*instances\/qa1 của instance "qa1"; sửa data_dir \/ --data-dir \/ \$ZANO_RELAY_DATA_DIR của instance này \(/);
    assert.ok(w.includes(DEFAULT_CONFIG) && !w.includes(cfgOf("qa1")), w);
    // qa1 owns its folder: it is not refused, and is told the default only gets a warning
    const q = check(load("qa1"));
    assert.match(q, /^Instance "qa1": instance "default" để thư mục dữ liệu .*qa1\/sub .* và chỉ bị cảnh báo \(instance mặc định không bao giờ bị từ chối\); sửa data_dir trong /);
    assert.ok(q.includes(DEFAULT_CONFIG), q);
  } finally {
    fs.rmSync(DEFAULT_CONFIG, { force: true });
    cleanInstances();
  }
});

test("media dir clash: media.dir / $ZANO_RELAY_MEDIA_DIR pointing at another instance's media is refused; the owner warns", () => {
  writeConfig(cfgOf("work"), "http:\n  port: 8770\n");
  writeConfig(cfgOf("pics"), `media:\n  dir: ${JSON.stringify(path.join(dataOf("work"), "media"))}\nhttp:\n  port: 8771\n`);
  try {
    assert.deepEqual(findClashes(load("pics"), { servesHttp: false, home }).map((c) => `${c.other}:${c.kind}:${c.refuse}`), ["work:media_dir:true"]);
    assert.throws(() => check(load("pics")), (e: unknown) => e instanceof ConfigError && /instance "work" cũng dùng thư mục media/.test(e.message) && /instances\/pics\/config\.yaml/.test(e.message));
    assert.match(check(load("work")), /^Instance "work": instance "pics" để media\.dir trùng thư mục media .* sửa media\.dir trong .*instances\/pics\/config\.yaml/);
    // a folder inside the other's media dir counts too, and so does the env variable
    const viaEnv = AppConfig.loadAppConfig({ instance: "other" }, { env: { ZANO_RELAY_MEDIA_DIR: path.join(DEFAULT_DATA, "media", "sub") }, home, cwd: home });
    writeConfig(cfgOf("other"), "http:\n  port: 8772\n");
    assert.throws(() => check(viaEnv), /instance "default" cũng dùng thư mục media/);
    // the default instance is never refused: it warns about the named instance that points into its media dir
    writeConfig(cfgOf("other"), `media:\n  dir: ${JSON.stringify(path.join(DEFAULT_DATA, "media"))}\nhttp:\n  port: 8772\n`);
    assert.match(check(load("default")), /Instance mặc định: instance "other" để media\.dir trùng/);
    // two instances that both put media in one outside folder: neither owns it, both are refused
    const shared = path.join(home, "shared-media");
    writeConfig(cfgOf("a1"), `media:\n  dir: ${JSON.stringify(shared)}\nhttp:\n  port: 8773\n`);
    writeConfig(cfgOf("a2"), `media:\n  dir: ${JSON.stringify(shared)}\nhttp:\n  port: 8774\n`);
    assert.throws(() => check(load("a1")), /instance "a2" cũng dùng thư mục media/);
    assert.throws(() => check(load("a2")), /instance "a1" cũng dùng thư mục media/);
    // separate media dirs (the default layout) never clash
    fs.rmSync(cfgOf("other"));
    fs.rmSync(cfgOf("pics"));
    assert.equal(check(load("work")), "");
  } finally {
    cleanInstances();
  }
});

/** Run `claimDataDir(named(name), dir)` in a child process that waits for `startAt` (ms epoch) first; resolves its exit code. */
function claimInChild(name: string, dir: string, startAt: number): Promise<number> {
  const mod = pathToFileURL(path.resolve(import.meta.dirname, "../../../../src/shared/config/instance_registry_adapter.ts")).href;
  const code = `import { InstanceRegistryAdapter } from ${JSON.stringify(mod)};
while (Date.now() < ${startAt}) {}
try { InstanceRegistryAdapter.claimDataDir({ name: ${JSON.stringify(name)}, isDefault: false }, ${JSON.stringify(dir)}); process.exit(0); }
catch (e) { process.stderr.write(String(e.message)); process.exit(3); }`;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "pipe"] });
    child.on("error", reject);
    child.on("exit", (c) => resolve(c ?? -1));
  });
}

test("two claims on the same fresh dir: exactly one wins, the other is refused, even when they race in two processes", async () => {
  const { dir: root, cleanup } = tempDir();
  try {
    // one after the other
    const seq = path.join(root, "seq");
    claimDataDir(named("alpha"), seq);
    assert.throws(() => claimDataDir(named("beta"), seq), /thuộc instance "alpha"/);
    assert.equal(readMarker(seq), "alpha");
    // at the same moment, several rounds: never two winners, never an overwritten or half-written marker
    for (let round = 0; round < 5; round++) {
      const dir = path.join(root, `race-${round}`);
      const startAt = Date.now() + 400;
      const [a, b] = await Promise.all([claimInChild("alpha", dir, startAt), claimInChild("beta", dir, startAt)]);
      assert.deepEqual([a, b].sort(), [0, 3], `round ${round}: exit codes ${a}, ${b}`);
      assert.equal(readMarker(dir), a === 0 ? "alpha" : "beta", `round ${round}`);
      assert.deepEqual(fs.readdirSync(dir), ["instance.json"], `round ${round}: no temp files left`);
    }
  } finally {
    cleanup();
  }
});
