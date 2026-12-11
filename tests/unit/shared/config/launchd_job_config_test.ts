import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { LaunchdJobConfig } from "../../../../src/shared/config/launchd_job_config.ts";
import { isolatedHome, writeConfig } from "../../../support/home_fixture.ts";
import { launchdJob, OWNER_HOME } from "../../../support/launchd_fixture.ts";

const { home } = isolatedHome();
const def = { configFile: path.join(home, ".config", "zano-relay", "config.yaml"), dataDir: path.join(home, ".local", "share", "zano-relay") };
const work = {
  configFile: path.join(home, ".config", "zano-relay", "instances", "work", "config.yaml"),
  dataDir: path.join(home, ".local", "share", "zano-relay", "instances", "work"),
};

test("a job is the instance's only when its arguments and environment resolve to the same config file and data dir (QA F1)", () => {
  const spec = (o: Parameters<typeof launchdJob>[0]) => launchdJob(o).job;
  assert.equal(LaunchdJobConfig.isJobFor(spec({ home }), def, OWNER_HOME), true, "the plist sets this HOME");
  assert.equal(LaunchdJobConfig.isJobFor(spec({}), def, home), true, "no HOME in the plist: launchd's home for the user");
  assert.equal(LaunchdJobConfig.isJobFor(spec({}), def, OWNER_HOME), false, "a temp HOME never owns the owner's live job");
  assert.equal(LaunchdJobConfig.isJobFor(spec({ home, instance: "work" }), def, OWNER_HOME), false, "another instance's config");
  assert.equal(LaunchdJobConfig.isJobFor(spec({ home, instance: "work" }), work, OWNER_HOME), true);
  assert.equal(LaunchdJobConfig.isJobFor(spec({ home, dataDir: path.join(home, "scratch") }), def, OWNER_HOME), false, "same config, another data dir");
  assert.equal(LaunchdJobConfig.isJobFor(undefined, def, home), false, "no details: never guessed");
  const noArgs = { plistPath: null, arguments: null, environment: { HOME: home }, workingDirectory: null };
  assert.equal(LaunchdJobConfig.isJobFor(noArgs, def, home), false);
  const badName = { ...noArgs, arguments: ["node", "cli.js", "--instance=Not_Valid", "daemon"] };
  assert.equal(LaunchdJobConfig.isJobFor(badName, def, home), false);
});

test("--config, --data-dir and their = forms, a data_dir in the config, and symlinked paths are resolved like the CLI does", () => {
  const cfg = writeConfig(path.join(home, "alt", "config.yaml"), "data_dir: ../alt-data\n");
  const ours = { configFile: cfg, dataDir: path.join(home, "alt-data") };
  const args = (...rest: string[]) => ({ plistPath: null, arguments: ["node", "/r/dist/cli.js", ...rest], environment: { HOME: home }, workingDirectory: "/r" });
  assert.equal(LaunchdJobConfig.isJobFor(args("--config", cfg, "daemon", "--launchd"), ours, OWNER_HOME), true);
  assert.equal(LaunchdJobConfig.isJobFor(args(`--config=${cfg}`, "daemon"), ours, OWNER_HOME), true);
  assert.equal(LaunchdJobConfig.isJobFor(args("--config", cfg, "-d", path.join(home, "x"), "daemon"), ours, OWNER_HOME), false);
  assert.equal(LaunchdJobConfig.isJobFor({ ...args("daemon"), environment: { HOME: home, ZANO_RELAY_CONFIG: cfg } }, ours, OWNER_HOME), true);
  // a symlink to the same folder is the same instance
  const link = path.join(home, "alt-link");
  fs.symlinkSync(path.join(home, "alt"), link);
  assert.equal(LaunchdJobConfig.isJobFor(args("--config", path.join(link, "config.yaml"), "daemon"), ours, OWNER_HOME), true);
});

test("ownState hides a foreign job's state and pid, keeps the instance's own, and drops the job details", () => {
  assert.deepEqual(LaunchdJobConfig.ownState(null, def, home), { state: null, isLabelUsedElsewhere: false, isJobUnreadable: false });
  assert.deepEqual(LaunchdJobConfig.ownState({ loaded: false, running: false, pid: null }, def, home), { state: { loaded: false, running: false, pid: null }, isLabelUsedElsewhere: false, isJobUnreadable: false });
  assert.deepEqual(LaunchdJobConfig.ownState(launchdJob({ pid: 81828 }), def, OWNER_HOME), { state: { loaded: false, running: false, pid: null }, isLabelUsedElsewhere: true, isJobUnreadable: false });
  assert.deepEqual(LaunchdJobConfig.ownState(launchdJob({ home, pid: 77 }), def, OWNER_HOME), { state: { loaded: true, running: true, pid: 77 }, isLabelUsedElsewhere: false, isJobUnreadable: false });
});

test("the bin form, attached and clustered short options are read like commander reads them (review item 4)", () => {
  const cfg = writeConfig(path.join(home, "bin", "config.yaml"), "data_dir: ../bin-data\n");
  const ours = { configFile: cfg, dataDir: path.join(home, "bin-data") };
  const run = (...argv: string[]) => ({ plistPath: null, arguments: argv, environment: { HOME: home }, workingDirectory: "/r" });
  const other = path.join(home, "other-data");
  // the CLI's entry is found wherever it sits: the bin, a package path (npx), node + dist/cli.js with node options
  assert.equal(LaunchdJobConfig.isJobFor(run("/usr/local/bin/zano-relay", "--config", cfg, "daemon"), ours, OWNER_HOME), true, "bin form");
  assert.equal(LaunchdJobConfig.isJobFor(run("/usr/local/bin/npx", "-y", "github:vinhmdev/zano-relay", "--config", cfg, "daemon"), ours, OWNER_HOME), true, "npx form");
  assert.equal(LaunchdJobConfig.isJobFor(run("node", "--enable-source-maps", "/r/dist/cli.js", "--config", cfg, "daemon"), ours, OWNER_HOME), true, "node options before the entry");
  // -d with its value attached, or in a cluster after the boolean -v: another data dir, so not ours
  for (const form of [["-d" + other], ["-vd", other], ["-vd" + other], ["-v", "-d", other], ["--data-dir=" + other]]) {
    assert.equal(LaunchdJobConfig.isJobFor(run("/usr/local/bin/zano-relay", "--config", cfg, ...form, "daemon"), ours, OWNER_HOME), false, form.join(" "));
    assert.deepEqual(LaunchdJobConfig.ownState({ loaded: true, running: true, pid: 9, job: run("/usr/local/bin/zano-relay", "--config", cfg, ...form, "daemon") }, ours, OWNER_HOME),
      { state: { loaded: false, running: false, pid: null }, isLabelUsedElsewhere: true, isJobUnreadable: false }, form.join(" "));
  }
  // the same forms naming our own data dir are ours
  const mine = path.join(home, "bin-data");
  assert.equal(LaunchdJobConfig.isJobFor(run("/usr/local/bin/zano-relay", "--config", cfg, "-vd" + mine, "daemon", "--launchd"), ours, OWNER_HOME), true);
  // the command's own options and values are skipped; `--` ends the options
  assert.equal(LaunchdJobConfig.isJobFor(run("/usr/local/bin/zano-relay", "--config", cfg, "daemon", "--http", "--port", "8765", "--", "-d", other), ours, OWNER_HOME), true);
});

test("arguments that cannot be read make the job unknown, never ours and never another config's (review item 3)", () => {
  const cfg = writeConfig(path.join(home, "unk", "config.yaml"), "");
  const ours = { configFile: cfg, dataDir: path.join(home, ".local", "share", "zano-relay") };
  const run = (argv: string[] | null) => ({ loaded: true, running: true, pid: 31, job: { plistPath: null, arguments: argv, environment: { HOME: home }, workingDirectory: "/r" } });
  const unknown = { state: null, isLabelUsedElsewhere: false, isJobUnreadable: true };
  const cases: [string, string[] | null][] = [
    ["no arguments block in launchctl print", null],
    ["an empty arguments block", []],
    ["no zano-relay entry", ["/usr/bin/python3", "/opt/other/app.py", "--config", cfg]],
    ["an unknown short option", ["/usr/local/bin/zano-relay", "--config", cfg, "-x", "daemon"]],
    ["an unknown short option in a cluster", ["/usr/local/bin/zano-relay", "--config", cfg, "-vq", "daemon"]],
    ["-d with nothing after it", ["/usr/local/bin/zano-relay", "--config", cfg, "-d"]],
    ["--config with nothing after it", ["/usr/local/bin/zano-relay", "--config"]],
    ["an invalid instance name", ["node", "/r/dist/cli.js", "--instance=Not_Valid", "daemon"]],
  ];
  for (const [why, argv] of cases) {
    assert.deepEqual(LaunchdJobConfig.ownState(run(argv), ours, OWNER_HOME), unknown, why);
    assert.equal(LaunchdJobConfig.isJobFor(run(argv).job, ours, OWNER_HOME), false, why);
  }
  // a loaded job with no details at all is unknown too
  assert.deepEqual(LaunchdJobConfig.ownState({ loaded: true, running: true, pid: 31 }, ours, OWNER_HOME), unknown);
});

test("a HOME given through a symlink (/tmp → /private/tmp) owns its job before config.yaml or the data dir exist (QA f61147f finding 5)", () => {
  const real = path.join(home, "real-home");
  const link = path.join(home, "link-home");
  fs.mkdirSync(real);
  fs.symlinkSync(real, link);
  // the instance runs with HOME=<link>, the plist says HOME=<real>; neither config.yaml nor the data dir exists yet
  const ours = { configFile: path.join(link, ".config", "zano-relay", "config.yaml"), dataDir: path.join(link, ".local", "share", "zano-relay") };
  assert.equal(fs.existsSync(ours.configFile), false);
  const job = (h: string) => ({ plistPath: null, arguments: ["node", "/r/dist/cli.js", "daemon", "--launchd"], environment: { HOME: h }, workingDirectory: "/r" });
  assert.equal(LaunchdJobConfig.isJobFor(job(real), ours, OWNER_HOME), true, "the same folder by its real path");
  assert.equal(LaunchdJobConfig.isJobFor(job(link), ours, OWNER_HOME), true, "the same folder by the link");
  assert.equal(LaunchdJobConfig.isJobFor(job(path.join(home, "another-home")), ours, OWNER_HOME), false, "another HOME is still not ours");
  assert.equal(LaunchdJobConfig.isJobFor(job(OWNER_HOME), ours, OWNER_HOME), false, "the owner's home is not this temp HOME");
});
