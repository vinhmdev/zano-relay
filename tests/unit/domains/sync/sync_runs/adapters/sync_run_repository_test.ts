import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { SaveAccountUseCase } from "../../../../../../src/domains/identity/account/index.ts";
import { RUN_STALE_MS, SyncRunRepository } from "../../../../../../src/domains/sync/sync_runs/adapters/sync_run_repository.ts";
import { OWN_ID } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { memoryDb, one } from "../../../../../support/database_fixture.ts";

describe("SyncRunRepository", () => {
  test("activeListenRun treats a run without a recent heartbeat as dead", () => {
    const db = memoryDb();
    let t = 1_000_000;
    const runs = new SyncRunRepository(db, () => t);
    const acc = new SaveAccountUseCase(db, () => t).ensureAccount(OWN_ID);
    const id = runs.startRun(acc, "listen", 1);
    assert.equal(runs.activeListenRun(acc, () => true)?.id, id);
    t += RUN_STALE_MS - 1;
    assert.equal(runs.activeListenRun(acc, () => true)?.id, id);
    runs.heartbeat(id);
    t += RUN_STALE_MS;
    assert.equal(runs.activeListenRun(acc, () => true), null);
    assert.equal(one<{ status: string }>(db, "SELECT status FROM sync_runs WHERE id = ?", id).status, "error");
  });

  test("liveRuns lists live sync and listen runs of any account without marking the dead or stale ones", () => {
    const db = memoryDb();
    let t = 1_000_000;
    const runs = new SyncRunRepository(db, () => t);
    const acc = new SaveAccountUseCase(db, () => t).ensureAccount(OWN_ID);
    const listen = runs.startRun(acc, "listen", 11);
    const sync = runs.startRun(acc, "sync", 12);
    runs.startRun(acc, "sync", 13);
    const alive = (pid: number) => pid !== 13;
    assert.deepEqual(runs.liveRuns(alive).map((r) => [r.id, r.command, r.pid]), [[sync, "sync", 12], [listen, "listen", 11]]);
    runs.finishRun(sync, "done", {});
    t += RUN_STALE_MS;
    assert.deepEqual(runs.liveRuns(alive), [], "stale heartbeat: not live");
    assert.equal(one<{ n: number }>(db, "SELECT count(*) AS n FROM sync_runs WHERE status = 'running'").n, 2, "nothing marked");
  });
});
