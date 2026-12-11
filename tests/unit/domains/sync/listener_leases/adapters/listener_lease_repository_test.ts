import { test } from "node:test";
import assert from "node:assert/strict";
import { ContactMapper } from "../../../../../../src/domains/directory/contacts/index.ts";
import { SaveAccountUseCase } from "../../../../../../src/domains/identity/account/index.ts";
import { LEASE_STALE_MS, ListenerLeaseRepository } from "../../../../../../src/domains/sync/listener_leases/adapters/listener_lease_repository.ts";
import { SELF_PROFILE } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { memoryDb } from "../../../../../support/database_fixture.ts";

function setup() {
  const db = memoryDb();
  const accountId = new SaveAccountUseCase(db).upsertAccount(ContactMapper.fromUser(SELF_PROFILE, "self"), true);
  let t = 1_000_000;
  const alive = new Set<number>([111, 222]);
  const repo = (pid: number, host = "mac") => {
    const r = new ListenerLeaseRepository(db, { now: () => t, isAlive: (p) => alive.has(p), hostname: host });
    return { r, holder: { ...r.newHolder("daemon"), pid } };
  };
  return { db, accountId, repo, alive, advance: (ms: number) => { t += ms; } };
}

test("only one holder at a time; the owner is reported to the loser", () => {
  const { accountId, repo } = setup();
  const a = repo(111);
  const b = repo(222);
  assert.equal(a.r.acquire(accountId, a.holder).acquired, true);
  const lost = b.r.acquire(accountId, { ...b.holder, holderKind: "listen" });
  assert.equal(lost.acquired, false);
  if (!lost.acquired) assert.equal(lost.owner.pid, 111);
  assert.equal(a.r.currentLease(accountId)?.holderKind, "daemon");
});

test("a dead owner on the same host, or a stale heartbeat, hands over cleanly", () => {
  const { accountId, repo, alive, advance } = setup();
  const a = repo(111);
  const b = repo(222);
  a.r.acquire(accountId, a.holder);
  alive.delete(111);
  const took = b.r.acquire(accountId, b.holder);
  assert.equal(took.acquired, true);
  if (took.acquired) assert.equal(took.tookOverFrom?.pid, 111);
  assert.equal(a.r.heartbeat(accountId, a.holder.holderId), false, "the old owner learns it lost the lease");

  // other host: pid can't be checked, only the heartbeat age counts
  const c = repo(333, "other-mac");
  assert.equal(c.r.acquire(accountId, c.holder).acquired, false);
  advance(LEASE_STALE_MS + 1);
  assert.equal(c.r.acquire(accountId, c.holder).acquired, true);
});

test("heartbeat keeps the lease; release frees it", () => {
  const { accountId, repo, advance } = setup();
  const a = repo(111, "other-host");
  const b = repo(222);
  a.r.acquire(accountId, a.holder);
  advance(LEASE_STALE_MS - 1000);
  assert.equal(a.r.heartbeat(accountId, a.holder.holderId), true);
  advance(LEASE_STALE_MS - 1000);
  assert.equal(b.r.acquire(accountId, b.holder).acquired, false);
  a.r.release(accountId, a.holder.holderId);
  assert.equal(a.r.currentLease(accountId), null);
  assert.equal(b.r.acquire(accountId, b.holder).acquired, true);
});
