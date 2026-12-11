import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryDb } from "../../../../../support/database_fixture.ts";

test("the open-batch listing the delivery loop runs every second is served by ix_notification_batches_open (review nit 10)", () => {
  const db = memoryDb();
  // the exact query of NotificationBatchRepository.openBatches
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT * FROM notification_batches WHERE pending_count > 0 ORDER BY first_seen_at, conversation_id").all() as Array<{ detail: string }>;
  const details = plan.map((p) => p.detail).join(" | ");
  assert.match(details, /USING INDEX ix_notification_batches_open/);
  assert.doesNotMatch(details, /TEMP B-TREE/, "no sort step: the index already has the order");
});
