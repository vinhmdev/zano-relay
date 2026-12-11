import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { DatabaseAdapter } from "../../../../src/core/database/database_adapter.ts";
import { MigrationAdapter } from "../../../../src/core/database/migration_adapter.ts";
import { SharedPacingAdapter } from "../../../../src/core/pacing/shared_pacing_adapter.ts";
import { tempDir } from "../../../support/database_fixture.ts";

test("two connections to one database get distinct slots ≥ the interval apart", () => {
  const { dir, cleanup } = tempDir();
  try {
    const file = path.join(dir, "z.db");
    const a = DatabaseAdapter.openDatabase(file);
    MigrationAdapter.migrate(a);
    const b = DatabaseAdapter.openDatabase(file);
    const now = () => 1_000_000;
    const pa = new SharedPacingAdapter(a, "zalo:1", 1500, async () => {}, now);
    const pb = new SharedPacingAdapter(b, "zalo:1", 1500, async () => {}, now);
    const slots = [pa.reserve(), pb.reserve(), pa.reserve(), pb.reserve()];
    assert.deepEqual(slots, [1_000_000, 1_001_500, 1_003_000, 1_004_500]);
    // another scope (another account) has its own pace
    assert.equal(new SharedPacingAdapter(b, "zalo:2", 1500, async () => {}, now).reserve(), 1_000_000);
    a.close();
    b.close();
  } finally {
    cleanup();
  }
});

test("wait() sleeps until the reserved slot", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const db = DatabaseAdapter.openDatabase(path.join(dir, "z.db"));
    MigrationAdapter.migrate(db);
    const delays: number[] = [];
    const p = new SharedPacingAdapter(db, "s", 1500, async (ms) => { delays.push(ms); }, () => 5000);
    await p.wait();
    await p.wait();
    await p.wait();
    assert.deepEqual(delays, [1501, 3001], "1 ms past each slot");
    db.close();
  } finally {
    cleanup();
  }
});

test("a timer that fires 1 ms early still leaves ≥ the interval between two calls (QA df55bfe #7)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const db = DatabaseAdapter.openDatabase(path.join(dir, "z.db"));
    MigrationAdapter.migrate(db);
    let t = 1_000_000;
    // Node's setTimeout may wake up to 1 ms before Date.now() reaches the target
    const earlySleep = async (ms: number) => { t += ms - 1; };
    const p = new SharedPacingAdapter(db, "s", 1500, earlySleep, () => t);
    const calls: number[] = [];
    for (let i = 0; i < 4; i++) {
      await p.wait();
      calls.push(t);
    }
    const gaps = calls.slice(1).map((at, i) => at - (calls[i] ?? 0));
    assert.ok(gaps.every((gap) => gap >= 1500), `gaps ${gaps.join(", ")}`);
    db.close();
  } finally {
    cleanup();
  }
});

test("a call that wakes late pushes the next slot: the gap after it is still ≥ the interval (QA df55bfe #7, round 2)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const db = DatabaseAdapter.openDatabase(path.join(dir, "z.db"));
    MigrationAdapter.migrate(db);
    let t = 1_000_000;
    const late = [0, 3, 0, 2, 0];
    // the 2nd and 4th sleeps wake 3 ms and 2 ms late (a busy event loop); the others on time
    const sleep = async (ms: number) => { t += ms + (late.shift() ?? 0); };
    const p = new SharedPacingAdapter(db, "s", 2000, sleep, () => t);
    const calls: number[] = [];
    for (let i = 0; i < 6; i++) {
      await p.wait();
      calls.push(t);
    }
    const gaps = calls.slice(1).map((at, i) => at - (calls[i] ?? 0));
    assert.ok(gaps.every((gap) => gap >= 2000), `gaps ${gaps.join(", ")}`);
    db.close();
  } finally {
    cleanup();
  }
});
