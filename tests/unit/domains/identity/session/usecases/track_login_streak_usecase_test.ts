import { test } from "node:test";
import assert from "node:assert/strict";
import { TrackLoginStreakUseCase } from "../../../../../../src/domains/identity/session/usecases/track_login_streak_usecase.ts";
import { count, memoryDb, one } from "../../../../../support/database_fixture.ts";

test("unreachable logins are counted in SQLite across runs, and a good login (or a dead session) ends the streak (review round 2, 1)", () => {
  const db = memoryDb();
  const clock = { t: 1_800_000_000_000 };
  const now = () => clock.t;
  const v1 = TrackLoginStreakUseCase.recordUnavailable(db, now);
  assert.deepEqual({ failures: v1.streak.failures, backoffMs: v1.backoffMs, report: v1.report }, { failures: 1, backoffMs: 60_000, report: false });
  clock.t += 60_000;
  const v2 = TrackLoginStreakUseCase.recordUnavailable(db, now);
  assert.deepEqual({ failures: v2.streak.failures, backoffMs: v2.backoffMs, report: v2.report }, { failures: 2, backoffMs: 120_000, report: false });
  assert.equal(one<{ failures: number }>(db, "SELECT failures FROM login_unavailable_streak").failures, 2, "stored, so the next process continues it");
  clock.t += 30 * 60_000;
  assert.equal(TrackLoginStreakUseCase.recordUnavailable(db, now).report, true, "30 min after the first failure");
  assert.equal(TrackLoginStreakUseCase.end(db)?.failures, 3);
  assert.equal(count(db, "login_unavailable_streak"), 0);
  assert.equal(TrackLoginStreakUseCase.end(db), null, "no streak, nothing to end");
  assert.equal(TrackLoginStreakUseCase.recordUnavailable(db, now).streak.failures, 1, "counting starts over");
  assert.throws(() => db.prepare("INSERT INTO login_unavailable_streak (id, failures, first_failed_at, last_failed_at) VALUES (2, 1, 0, 0)").run(), /CHECK/, "one row only");
});
