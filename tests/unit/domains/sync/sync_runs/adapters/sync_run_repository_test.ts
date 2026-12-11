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

  test("closeDeadRuns closes running runs whose process is gone, of any account; a live process with an old heartbeat stays running (Mac asleep)", () => {
    const db = memoryDb();
    let t = 1_000_000;
    const runs = new SyncRunRepository(db, () => t);
    const acc = new SaveAccountUseCase(db, () => t).ensureAccount(OWN_ID);
    const gone = runs.startRun(acc, "sync", 21, true, 0);
    const asleep = runs.startRun(acc, "listen", 22);
    const finished = runs.startRun(acc, "sync", 23);
    runs.finishRun(finished, "done", {});
    t += 10 * RUN_STALE_MS;
    const alive = (pid: number) => pid !== 21;
    assert.equal(runs.closeDeadRuns(alive), 1);
    const row = (id: number) => one<{ status: string; error: string | null; finished_at: number | null }>(db, "SELECT status, error, finished_at FROM sync_runs WHERE id = ?", id);
    assert.deepEqual({ ...row(gone) }, { status: "error", error: "tiến trình chạy lượt này đã dừng giữa chừng (bị tắt, hoặc không còn báo hiệu)", finished_at: t });
    assert.equal(row(asleep).status, "running", "its next heartbeat renews it");
    runs.heartbeat(asleep);
    assert.equal(runs.activeListenRun(acc, alive)?.id, asleep);
    assert.equal(row(finished).status, "done", "a finished run is never touched");
    assert.equal(runs.closeDeadRuns(alive), 0);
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
