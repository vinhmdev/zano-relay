import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { SyncStateRepository } from "../../../../../../src/domains/sync/sync_state/index.ts";
import { count, tickingClock } from "../../../../../support/database_fixture.ts";
import { ingestSetup as setup } from "../../../../../support/ingest_fixture.ts";

describe("group events + sync_state", () => {
  test("sync_state keeps checkpoints, accumulates counts and can keep the previous checkpoint", () => {
    const { db, accountId } = setup();
    const s = new SyncStateRepository(db, tickingClock());
    s.set(accountId, "group_history:1", { status: "running", checkpoint: { lastMsgId: "a" }, itemsDelta: 50 });
    s.set(accountId, "group_history:1", { status: "running", itemsDelta: 50 });
    let row = s.get<{ lastMsgId: string }>(accountId, "group_history:1");
    assert.equal(row?.checkpoint?.lastMsgId, "a");
    assert.equal(row?.itemsDone, 100);
    s.set(accountId, "group_history:1", { status: "done", checkpoint: { lastMsgId: "b" } });
    row = s.get(accountId, "group_history:1");
    assert.equal(row?.status, "done");
    assert.ok(row?.finishedAt);
    assert.equal(count(db, "sync_state"), 1);
  });
});
