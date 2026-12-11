import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { PackageCopyAdapter } from "../../../../src/core/filesystem/package_copy_adapter.ts";

function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** A package with one dependency, which needs another at a nested (conflicting) version. */
function makePackage(root: string, layout: "checkout" | "npx"): { packageDir: string; base: string } {
  const base = path.join(root, layout);
  const packageDir = layout === "checkout" ? base : path.join(base, "node_modules", "app");
  write(path.join(packageDir, "package.json"), JSON.stringify({ name: "app", version: "1.2.3", files: ["dist"], dependencies: { a: "1" } }));
  write(path.join(packageDir, "dist", "cli.js"), "console.log('app');\n");
  write(path.join(packageDir, "src", "secret_dev_only.ts"), "not published\n");
  write(path.join(base, "node_modules", "a", "package.json"), JSON.stringify({ name: "a", version: "1.0.0", dependencies: { b: "2" } }));
  write(path.join(base, "node_modules", "a", "index.js"), "a\n");
  write(path.join(base, "node_modules", "a", "node_modules", "b", "package.json"), JSON.stringify({ name: "b", version: "2.0.0" }));
  write(path.join(base, "node_modules", "b", "package.json"), JSON.stringify({ name: "b", version: "1.0.0" }));
  write(path.join(base, "node_modules", "devonly", "package.json"), JSON.stringify({ name: "devonly", version: "9.9.9" }));
  return { packageDir, base };
}

for (const layout of ["checkout", "npx"] as const) {
  test(`${layout}: copies the published files and the runtime closure at the same relative paths, nothing else; reused while unchanged`, () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "zr-copy-"));
    try {
      const { packageDir, base } = makePackage(root, layout);
      const target = path.join(root, "runtime");
      const copy = PackageCopyAdapter.ensureCopy(packageDir, target);
      assert.equal(copy.isNew, true);
      assert.match(copy.id, /^1\.2\.3-[0-9a-f]{12}$/);
      assert.equal(copy.packageDir, path.join(copy.dir, path.relative(base, packageDir)));
      assert.ok(fs.existsSync(path.join(copy.packageDir, "dist", "cli.js")));
      assert.ok(!fs.existsSync(path.join(copy.packageDir, "src")), "only package.json files");
      assert.ok(fs.existsSync(path.join(copy.dir, "node_modules", "a", "index.js")));
      assert.equal((JSON.parse(fs.readFileSync(path.join(copy.dir, "node_modules", "a", "node_modules", "b", "package.json"), "utf8")) as { version: string }).version, "2.0.0", "nested version kept");
      assert.ok(!fs.existsSync(path.join(copy.dir, "node_modules", "devonly")), "not in the closure");
      assert.ok(!fs.existsSync(path.join(copy.dir, "node_modules", "b")), "b@1 is not needed: a resolves its nested b@2");
      assert.equal(PackageCopyAdapter.ensureCopy(packageDir, target).isNew, false);
      // a new build is a new copy; the old one goes once nothing keeps it
      fs.appendFileSync(path.join(packageDir, "dist", "cli.js"), "// changed\n");
      const next = PackageCopyAdapter.ensureCopy(packageDir, target);
      assert.notEqual(next.id, copy.id);
      assert.deepEqual(PackageCopyAdapter.pruneCopies(target, new Set([next.id])), [copy.id]);
      assert.deepEqual(fs.readdirSync(target), [next.id]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

test("a missing required dependency refuses the copy and leaves nothing behind", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zr-copy-"));
  try {
    const { packageDir, base } = makePackage(root, "checkout");
    fs.rmSync(path.join(base, "node_modules", "a"), { recursive: true });
    const target = path.join(root, "runtime");
    assert.throws(() => PackageCopyAdapter.ensureCopy(packageDir, target), /Thiếu thư viện a/);
    assert.ok(!fs.existsSync(target) || fs.readdirSync(target).length === 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("prune leaves a young interrupted copy alone (another process may be writing it) and removes one older than the stale age", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zr-copy-"));
  try {
    const target = path.join(root, "runtime");
    fs.mkdirSync(path.join(target, ".1.0.0-aaaaaaaaaaaa.tmp-999"), { recursive: true });
    const old = path.join(target, ".1.0.0-bbbbbbbbbbbb.tmp-998");
    fs.mkdirSync(old);
    const tenMinutesAgo = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(old, tenMinutesAgo, tenMinutesAgo);
    assert.deepEqual(PackageCopyAdapter.pruneCopies(target, new Set()), [".1.0.0-bbbbbbbbbbbb.tmp-998"]);
    assert.deepEqual(fs.readdirSync(target), [".1.0.0-aaaaaaaaaaaa.tmp-999"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runtime lock across processes: the second holder waits until the first lets go, and its prune keeps the first's fresh copy", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zr-copy-"));
  try {
    const target = path.join(root, "runtime");
    const adapter = path.resolve(import.meta.dirname, "../../../../src/core/filesystem/package_copy_adapter.ts");
    // the other process: takes the lock, starts a copy (tmp folder), renames it into place, lets go after 600 ms
    const script = `
      import fs from "node:fs"; import path from "node:path";
      const { PackageCopyAdapter } = await import(${JSON.stringify(adapter)});
      const target = ${JSON.stringify(target)};
      await PackageCopyAdapter.withRuntimeLock(target, async () => {
        fs.mkdirSync(path.join(target, ".2.0.0-cccccccccccc.tmp-" + process.pid), { recursive: true });
        fs.writeFileSync(path.join(${JSON.stringify(root)}, "child-in"), "");
        await new Promise((r) => setTimeout(r, 600));
        fs.renameSync(path.join(target, ".2.0.0-cccccccccccc.tmp-" + process.pid), path.join(target, "2.0.0-cccccccccccc"));
        fs.writeFileSync(path.join(${JSON.stringify(root)}, "child-out"), "");
      });`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
    const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
    for (let i = 0; i < 200 && !fs.existsSync(path.join(root, "child-in")); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(fs.existsSync(path.join(root, "child-in")), `the other process took the lock (${stderr})`);
    // this process prunes with an empty keep list, as a reinstall would before the other's plist exists
    const removed = await PackageCopyAdapter.withRuntimeLock(target, () => {
      assert.ok(fs.existsSync(path.join(root, "child-out")), "ran only after the other process let go");
      return PackageCopyAdapter.pruneCopies(target, new Set(["2.0.0-cccccccccccc"]));
    });
    assert.deepEqual(removed, []);
    assert.equal(await exited, 0, stderr);
    assert.deepEqual(fs.readdirSync(target), ["2.0.0-cccccccccccc"], "lock released, the copy kept");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runtime lock: a holder that is gone, or that has held it past the stale age, is taken over; a live fresh one is waited for", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zr-copy-"));
  try {
    const lock = path.join(root, ".lock");
    fs.writeFileSync(lock, JSON.stringify({ pid: 999_999, at: Date.now() }));
    assert.equal(await PackageCopyAdapter.withRuntimeLock(root, () => "dead holder", { isAlive: () => false }), "dead holder");
    fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid, at: Date.now() - 10 * 60_000 }));
    assert.equal(await PackageCopyAdapter.withRuntimeLock(root, () => "stale holder", { isAlive: () => true }), "stale holder");
    assert.equal(fs.existsSync(lock), false, "released");
    fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid, at: Date.now() }));
    await assert.rejects(() => PackageCopyAdapter.withRuntimeLock(root, () => "never", { isAlive: () => true, timeoutMs: 100, pollMs: 10 }), /đang giữ/);
    assert.equal((JSON.parse(fs.readFileSync(lock, "utf8")) as { pid: number }).pid, process.ppid, "a live holder's lock is left as it is");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
