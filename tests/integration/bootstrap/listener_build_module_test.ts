import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ListenerBuildModule, type ListenerBuildInput } from "../../../src/bootstrap/listener_build_module.ts";
import { isolatedHome } from "../../support/home_fixture.ts";

const { home } = isolatedHome();
const RUNTIME = path.join(home, "runtime");
const HOUR = 3_600_000;

/** A built package; `code` is what its cli.js holds, `builtAgoMs` how long ago it was built. */
function build(dir: string, o: { version?: string; code?: string; migrations?: number; isCheckout?: boolean; builtAgoMs?: number } = {}): string {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
  fs.mkdirSync(path.join(dir, "migrations"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "zano-relay", version: o.version ?? "0.1.1", files: ["dist", "migrations"] }));
  fs.writeFileSync(path.join(dir, "dist", "cli.js"), o.code ?? "// page\n");
  for (let i = 0; i < (o.migrations ?? 2); i++) fs.writeFileSync(path.join(dir, "migrations", `000${i}.sql`), "");
  if (o.isCheckout) for (const f of [".git", "Makefile"]) fs.writeFileSync(path.join(dir, f), "");
  const builtAt = new Date(Date.now() - (o.builtAgoMs ?? 2 * HOUR));
  fs.utimesSync(path.join(dir, "dist", "cli.js"), builtAt, builtAt);
  return dir;
}

const PAGE = build(path.join(home, "page"));
const lease = (pid: number, over: Partial<NonNullable<ListenerBuildInput["lease"]>> = {}) => ({ holderKind: "daemon", pid, acquiredAt: Date.now(), ...over });
const describe = (dir: string, over: Partial<ListenerBuildInput> = {}) => {
  const b = ListenerBuildModule.describe({
    instance: "default", packageDir: PAGE, runtimeRoot: RUNTIME, lease: lease(7), canReinstall: true,
    job: { isRunning: true, pid: 7, arguments: ["/usr/local/bin/node", path.join(dir, "dist", "cli.js"), "daemon", "--launchd"] }, ...over,
  });
  return [b.running_build, b.update_by, b.update_command];
};

test("a runtime copy: the page's own build is current; another one is older, or newer by its version or its migrations", () => {
  assert.deepEqual(describe(build(path.join(RUNTIME, "same"))), ["current", null, null]);
  assert.deepEqual(describe(build(path.join(RUNTIME, "old"), { version: "0.1.0" })), ["older", "reinstall", null]);
  assert.deepEqual(describe(build(path.join(RUNTIME, "work"), { code: "// v0.1.1\n", migrations: 1 })), ["older", "reinstall", null], "the version was not raised yet");
  assert.deepEqual(describe(path.join(RUNTIME, "old"), { canReinstall: false }), ["older", "login", null], "Bật lại needs a session");
  assert.deepEqual(describe(build(path.join(RUNTIME, "next"), { version: "0.2.0", migrations: 1 })), ["newer", null, null]);
  assert.deepEqual(describe(build(path.join(RUNTIME, "main"), { migrations: 3 })), ["newer", null, null]);
  assert.deepEqual(describe(path.join(RUNTIME, "gone")), ["unknown", "reinstall", null], "its folder was removed");
});

test("a job installed from a git checkout: the command to run there, not Bật lại", () => {
  const clone = build(path.join(home, "ma nguon"), { code: "// v0.1.1\n", migrations: 1, isCheckout: true });
  assert.deepEqual(describe(clone), ["older", "make", `cd '${clone}' && git pull && make install && make daemon-install`]);
  assert.deepEqual(describe(clone, { instance: "cong-viec" }).at(2), `cd '${clone}' && git pull && make install && make daemon-install NAME=cong-viec`);
});

test("a checkout rebuilt under its running listener: the files are the page's, the process still runs the old code", () => {
  const clone = build(path.join(home, "clone"), { isCheckout: true });
  assert.deepEqual(describe(clone, { lease: lease(7, { acquiredAt: Date.now() - 3 * HOUR }) }), ["older", "make", `cd ${clone} && make daemon-install`]);
  assert.deepEqual(describe(clone, { lease: lease(7, { acquiredAt: Date.now() - HOUR }) }), ["current", null, null]);
});

test("who listens is not always the job: nobody, a command in Terminal, a phone sync in between, a job that cannot be read", () => {
  const dir = path.join(RUNTIME, "same");
  const stopped = { isRunning: false, pid: null, arguments: null };
  assert.deepEqual(describe(dir, { job: stopped, lease: null }), [null, null, null]);
  assert.deepEqual(describe(dir, { job: stopped, lease: lease(9) }), ["unknown", "stop_other", null]);
  assert.deepEqual(describe(dir, { lease: lease(9, { holderKind: "listen" }) }), ["unknown", "stop_other", null]);
  assert.deepEqual(describe(dir, { lease: lease(9, { holderKind: "phone_sync" }) }), ["current", null, null]);
  assert.deepEqual(describe(dir, { job: null }), ["unknown", null, null]);
});

test("a checkout with the page's files and another version of a transitive dependency is current; a runtime copy is not", () => {
  const withDependency = (dir: string, version: string): string => {
    const file = path.join(dir, "package.json");
    fs.writeFileSync(file, JSON.stringify({ ...(JSON.parse(fs.readFileSync(file, "utf8")) as object), dependencies: { direct: "1.0.0" } }));
    for (const [name, pkg] of [["direct", { version: "1.0.0", dependencies: { hono: "^4.0.0" } }], ["hono", { version }]] as const) {
      fs.mkdirSync(path.join(dir, "node_modules", name), { recursive: true });
      fs.writeFileSync(path.join(dir, "node_modules", name, "package.json"), JSON.stringify({ name, ...pkg }));
    }
    return dir;
  };
  const packageDir = withDependency(build(path.join(home, "npx page")), "4.13.27");
  const clone = withDependency(build(path.join(home, "locked"), { isCheckout: true }), "4.13.24");
  assert.deepEqual(describe(clone, { packageDir }), ["current", null, null]);
  assert.deepEqual(describe(withDependency(build(path.join(RUNTIME, "locked")), "4.13.24"), { packageDir }), ["older", "reinstall", null]);
});
