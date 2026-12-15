import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { DatabaseAdapter, type Db } from "../../../../../../src/core/database/database_adapter.ts";
import { MigrationAdapter } from "../../../../../../src/core/database/migration_adapter.ts";
import { WebhookDeliveryRepository } from "../../../../../../src/domains/notification/webhook/adapters/webhook_delivery_repository.ts";
import type { WebhookNotification } from "../../../../../../src/domains/notification/webhook/models/webhook_notification_model.ts";
import { tempDir } from "../../../../../support/database_fixture.ts";
import { WebhookDeliveryV011 } from "../../../../../support/webhook_delivery_v011_fixture.ts";

const ALL = MigrationAdapter.loadMigrations();
/** what the released v0.1.1 ships */
const V011 = ALL.filter((m) => m.version <= 14);

const lost = (incident: number): WebhookNotification => ({
  event: "zalo.session_lost", reason: "kicked", at: { iso: "2026-12-15T10:00:00.000+07:00", epoch_ms: 1 }, delivery_id: `zalo.session_lost:${incident}`,
} as WebhookNotification);
const input = (incident: number) => ({ payload: lost(incident), accountId: null, conversationId: null });

/** Everything in the schema that is not the outbox: name and SQL. */
const otherObjects = (db: Db) => db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name <> 'webhook_deliveries' ORDER BY type, name").all().map((r) => ({ ...r }));

/** A v0.1.1 listener with its database open, then 0015 applied through another connection, as an agent's MCP process does. */
function migratedUnderV011(t: { after(fn: () => void): void }, now: () => number) {
  const { dir, cleanup } = tempDir();
  const file = path.join(dir, "zano-relay.db");
  const listener = DatabaseAdapter.openDatabase(file);
  MigrationAdapter.migrate(listener, V011);
  const old = new WebhookDeliveryV011(listener, now);
  assert.equal(old.enqueue(input(1)), true, "queued before the migration");
  const before = otherObjects(listener);
  const mcp = DatabaseAdapter.openDatabase(file);
  assert.ok(MigrationAdapter.migrate(mcp, ALL).includes(15));
  t.after(() => { mcp.close(); listener.close(); cleanup(); });
  return { listener, mcp, old, before };
}

test("migration 0015 under a running v0.1.1 listener: its own statements still queue, drop duplicates, claim, finish, cancel and prune", (t) => {
  let now = 1_000;
  const { mcp, old } = migratedUnderV011(t, () => now);
  const id = (incident: number): number => old.getByDeliveryId(`zalo.session_lost:${incident}`)?.id ?? -1;
  assert.equal(old.enqueue(input(1)), false, "the row from before the migration is still a duplicate");
  for (const n of [2, 3, 4, 5]) assert.equal(old.enqueue(input(n)), true);
  assert.equal(old.enqueue(input(2)), false, "a duplicate of a row queued after the migration");

  const due = old.nextDue();
  assert.equal(due?.deliveryId, "zalo.session_lost:1", "oldest first");
  old.claim(id(1), now + 500);
  assert.equal(old.nextDue()?.deliveryId, "zalo.session_lost:2", "a claimed row is held");
  old.markDelivered(id(1), 202);
  old.claim(id(2), now + 500);
  old.markRetry(id(2), now + 100, 503, "HTTP 503");
  assert.equal(old.lastProblem()?.deliveryId, "zalo.session_lost:2");
  old.claim(id(3), now + 500);
  old.release(id(3));
  assert.equal(old.getByDeliveryId("zalo.session_lost:3")?.attempts, 0);
  old.markFailed(id(4), 400, "HTTP 400");
  assert.equal(old.cancelPending("zalo.session_lost:5", "over"), true);
  assert.deepEqual(old.countByStatus(), { pending: 2, delivered: 1, failed: 1, cancelled: 1 });
  assert.deepEqual(old.pendingTimes(), { oldestCreatedAt: 1_000, nextAttemptAt: 1_000 });
  assert.equal(old.lastDeliveredAt(), 1_000);

  // the new build reads the same rows as the target "config", and never queues one of them twice
  const next = new WebhookDeliveryRepository(mcp, () => now);
  assert.deepEqual(next.dueTargetIds(), ["config"]);
  assert.equal(next.nextDue("config")?.deliveryId, "zalo.session_lost:3");
  assert.equal(next.enqueue({ ...input(3), targetId: "config" }), false);
  now = 2_000;
  assert.equal(old.pruneFinished(now), 3);
});

test("migration 0015 touches nothing but the outbox: every other table, index and trigger is the one v0.1.1 wrote to", (t) => {
  const { mcp, before } = migratedUnderV011(t, () => 1_000);
  assert.deepEqual(otherObjects(mcp), before);
  const added = mcp.prepare("PRAGMA table_info(webhook_deliveries)").all().filter((c) => c.name === "target_id");
  assert.deepEqual(added.map((c) => [c.notnull, c.dflt_value]), [[1, "'config'"]]);
});

test("one row per target: a duplicate is dropped per target, every row carries the same receiver-visible id, and cancelling it closes them all", (t) => {
  const { dir, cleanup } = tempDir();
  const db = DatabaseAdapter.openDatabase(path.join(dir, "zano-relay.db"));
  t.after(() => { db.close(); cleanup(); });
  MigrationAdapter.migrate(db);
  const repo = new WebhookDeliveryRepository(db, () => 1_000);
  for (const targetId of ["config", "t-1", "t-2"]) {
    assert.equal(repo.enqueue({ ...input(1), targetId }), true, targetId);
    assert.equal(repo.enqueue({ ...input(1), targetId }), false, targetId);
    const row = repo.nextDue(targetId);
    assert.equal(row?.deliveryId, "zalo.session_lost:1", targetId);
    assert.equal((JSON.parse(row?.payloadJson ?? "{}") as { delivery_id?: string }).delivery_id, "zalo.session_lost:1");
  }
  repo.enqueue({ ...input(11), targetId: "t-1" });
  assert.equal(repo.pendingIds("zalo.session_lost:1").length, 3);
  assert.equal(repo.cancelPending({ deliveryId: "zalo.session_lost:1" }, "over"), 3);
  assert.equal(repo.pendingIds("zalo.session_lost:11").length, 1);
});
