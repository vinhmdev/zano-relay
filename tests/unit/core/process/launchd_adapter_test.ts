import { test } from "node:test";
import assert from "node:assert/strict";
import { LaunchdAdapter, type LaunchctlRunner, type LaunchdKnownState } from "../../../../src/core/process/launchd_adapter.ts";

/** The shape of a real `launchctl print` (macOS 15+), paths made up. */
const PRINT_RUNNING = `gui/501/local.zano-relay.work = {
\tactive count = 1
\tpath = /Users/u/Library/LaunchAgents/local.zano-relay.work.plist
\ttype = LaunchAgent
\tstate = running

\tprogram = /usr/local/bin/node
\targuments = {
\t\t/usr/local/bin/node
\t\t/Users/u/zano-relay/dist/cli.js
\t\t--instance
\t\twork
\t\tdaemon
\t\t--launchd
\t}

\tworking directory = /Users/u/zano-relay

\tstdout path = /Users/u/Library/Logs/zano-relay/instances/work/daemon.log
\tinherited environment = {
\t\tSSH_AUTH_SOCK => /var/run/com.apple.launchd.x/Listeners
\t}

\tdefault environment = {
\t\tPATH => /usr/bin:/bin:/usr/sbin:/sbin
\t}

\tenvironment = {
\t\tPATH => /usr/local/bin:/usr/bin:/bin
\t\tXPC_SERVICE_NAME => local.zano-relay.work
\t}

\tresource coalition = {
\t\tID = 936
\t\tstate = active
\t}
\tpid = 4242
}`;

test("reads loaded / running / pid and what the job runs (arguments, environment, cwd, plist) from `launchctl print`, and never runs anything else", async () => {
  const calls: string[][] = [];
  const run = (stdout: string, code = 0): LaunchctlRunner => async (args) => {
    calls.push(args);
    return { code, stdout };
  };
  assert.deepEqual(await LaunchdAdapter.jobState("local.zano-relay.work", run(PRINT_RUNNING), "darwin", 501), {
    loaded: true, running: true, pid: 4242, lastExitCode: null,
    job: {
      plistPath: "/Users/u/Library/LaunchAgents/local.zano-relay.work.plist",
      arguments: ["/usr/local/bin/node", "/Users/u/zano-relay/dist/cli.js", "--instance", "work", "daemon", "--launchd"],
      // only the job's own environment block: not the inherited or default one
      environment: { PATH: "/usr/local/bin:/usr/bin:/bin", XPC_SERVICE_NAME: "local.zano-relay.work" },
      workingDirectory: "/Users/u/zano-relay",
    },
  });
  assert.deepEqual(calls[0], ["print", "gui/501/local.zano-relay.work"]);
  assert.deepEqual(await LaunchdAdapter.jobState("x", run("\tstate = not running\n"), "darwin", 501), {
    loaded: true, running: false, pid: null, lastExitCode: null, job: { plistPath: null, arguments: null, environment: {}, workingDirectory: null },
  }, "no arguments block: unknown, never guessed");
  assert.deepEqual(await LaunchdAdapter.jobState("x", run("", 113), "darwin", 501), { loaded: false, running: false, pid: null });
  // QA 51b7e43 finding 3: only 113 means "no such job"; a timeout or any other failure is unknown, a state of its own
  for (const code of [1, 5, 124]) {
    assert.deepEqual(await LaunchdAdapter.jobState("x", run("", code), "darwin", 501), { isUnknown: true }, `exit ${code}`);
  }
  assert.ok(calls.every((a) => a[0] === "print"));
  assert.equal(await LaunchdAdapter.jobState("x", run(PRINT_RUNNING), "linux", 501), null);
});

test("kickstart runs exactly `launchctl kickstart -k gui/<uid>/<label>` and reports its exit code; null off macOS", async () => {
  const calls: string[][] = [];
  const run: LaunchctlRunner = async (args) => {
    calls.push(args);
    return { code: 0, stdout: "" };
  };
  assert.deepEqual(await LaunchdAdapter.kickstart("local.zano-relay.work", run, "darwin", 501), { code: 0 });
  assert.deepEqual(calls, [["kickstart", "-k", "gui/501/local.zano-relay.work"]]);
  assert.equal(await LaunchdAdapter.kickstart("x", run, "linux", 501), null);
  assert.equal(calls.length, 1);
});

test("last exit code: a number when launchd shows one, null for '(never exited)'", async () => {
  const run = (stdout: string): LaunchctlRunner => async () => ({ code: 0, stdout });
  assert.equal((await LaunchdAdapter.jobState("x", run("\tstate = not running\n\tlast exit code = 78: EX_CONFIG\n"), "darwin", 501) as LaunchdKnownState).lastExitCode, 78);
  assert.equal((await LaunchdAdapter.jobState("x", run("\tlast exit code = 0\n"), "darwin", 501) as LaunchdKnownState).lastExitCode, 0);
  assert.equal((await LaunchdAdapter.jobState("x", run("\tlast exit code = (never exited)\n"), "darwin", 501) as LaunchdKnownState).lastExitCode, null);
});

test("bootstrap and bootout run exactly `launchctl bootstrap gui/<uid> <plist>` and `launchctl bootout gui/<uid>/<label>`; null off macOS", async () => {
  const calls: string[][] = [];
  const run: LaunchctlRunner = async (args) => {
    calls.push(args);
    return { code: 0, stdout: "" };
  };
  assert.deepEqual(await LaunchdAdapter.bootstrap("/h/Library/LaunchAgents/local.zano-relay.test.x.plist", run, "darwin", 501), { code: 0 });
  assert.deepEqual(await LaunchdAdapter.bootout("local.zano-relay.test.x", run, "darwin", 501), { code: 0 });
  assert.deepEqual(calls, [
    ["bootstrap", "gui/501", "/h/Library/LaunchAgents/local.zano-relay.test.x.plist"],
    ["bootout", "gui/501/local.zano-relay.test.x"],
  ]);
  assert.equal(await LaunchdAdapter.bootstrap("/x.plist", run, "linux", 501), null);
  assert.equal(await LaunchdAdapter.bootout("x", run, "linux", 501), null);
  assert.equal(calls.length, 2);
});
