import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { LoginLockAdapter } from "../../../../../../src/domains/identity/session/adapters/login_lock_adapter.ts";
import { tempDir } from "../../../../../support/database_fixture.ts";

test("login.lock: one holder at a time, 0600, a dead holder's lock is taken over, release only by the holder", (t) => {
  const { dir, cleanup } = tempDir();
  t.after(cleanup);
  const alive = new Set([100, 200]);
  const isAlive = (pid: number) => alive.has(pid);
  assert.equal(LoginLockAdapter.acquire(dir, 100, isAlive), null);
  assert.equal(fs.statSync(LoginLockAdapter.lockFile(dir)).mode & 0o777, 0o600);
  assert.equal(LoginLockAdapter.acquire(dir, 200, isAlive), 100, "held by a live process");
  LoginLockAdapter.release(dir, 200);
  assert.ok(fs.existsSync(LoginLockAdapter.lockFile(dir)), "only the holder releases");
  alive.delete(100);
  assert.equal(LoginLockAdapter.acquire(dir, 200, isAlive), null, "stale lock replaced");
  LoginLockAdapter.release(dir, 200);
  assert.equal(fs.existsSync(LoginLockAdapter.lockFile(dir)), false);
  fs.writeFileSync(LoginLockAdapter.lockFile(dir), "garbage");
  assert.equal(LoginLockAdapter.acquire(dir, 100, isAlive), null, "an unreadable lock is replaced");
});

test("login.lock: two processes clearing the same stale lock never both hold it", (t) => {
  const { dir, cleanup } = tempDir();
  t.after(cleanup);
  fs.writeFileSync(LoginLockAdapter.lockFile(dir), JSON.stringify({ pid: 999 }), { mode: 0o600 });
  const alive = (pid: number) => pid === 100 || pid === 200;
  let raced = false;
  // B sees the dead holder 999; right then A clears the stale lock and takes it, before B moves the file
  const isAliveB = (pid: number) => {
    if (pid === 999 && !raced) {
      raced = true;
      assert.equal(LoginLockAdapter.acquire(dir, 100, alive), null, "A gets the lock");
    }
    return alive(pid);
  };
  assert.equal(LoginLockAdapter.acquire(dir, 200, isAliveB), 100, "B sees A's live lock, it does not take it over");
  assert.deepEqual(JSON.parse(fs.readFileSync(LoginLockAdapter.lockFile(dir), "utf8")), { pid: 100 });
  assert.deepEqual(fs.readdirSync(dir), ["login.lock"], "no moved-aside file left behind");
});
