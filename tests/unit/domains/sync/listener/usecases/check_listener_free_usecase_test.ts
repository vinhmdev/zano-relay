import { test } from "node:test";
import assert from "node:assert/strict";
import { SaveAccountUseCase } from "../../../../../../src/domains/identity/account/index.ts";
import { CheckListenerFreeUseCase } from "../../../../../../src/domains/sync/listener/index.ts";
import { ListenerLeaseRepository } from "../../../../../../src/domains/sync/listener_leases/adapters/listener_lease_repository.ts";
import { count, memoryDb } from "../../../../../support/database_fixture.ts";

test("QA D2: reports a live lease of any account, ignores dead or stale ones, and writes nothing", () => {
  const db = memoryDb();
  const acc = new SaveAccountUseCase(db).ensureAccount("7001000000000000001");
  assert.equal(CheckListenerFreeUseCase.execute(db), null);
  let alive = true;
  let t = 1_000_000;
  const deps = { isAlive: () => alive, now: () => t, hostname: "mac" };
  const leases = new ListenerLeaseRepository(db, deps);
  assert.equal(leases.acquire(acc, leases.newHolder("daemon", 4242)).acquired, true);
  assert.match(CheckListenerFreeUseCase.execute(db, deps) ?? "", /daemon, pid 4242 trên mac/);
  alive = false;
  assert.equal(CheckListenerFreeUseCase.execute(db, deps), null, "dead process on this host");
  alive = true;
  t += 60_000;
  assert.equal(CheckListenerFreeUseCase.execute(db, deps), null, "no heartbeat for LEASE_STALE_MS");
  assert.equal(count(db, "listener_leases"), 1, "read-only: the stale row is left for acquire() to take over");
});
