import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { LoginStreakRepository } from "../adapters/login_streak_repository.ts";
import type { LoginStreak, LoginStreakVerdict } from "../models/login_streak_model.ts";
import { LoginFailureService } from "../services/login_failure_service.ts";

/**
 * The daemon's record of consecutive runs whose login could not reach Zalo (ADR-0004 §7): each such
 * run adds one and learns how long to wait before exiting and whether to tell the owner; a run that
 * logs in, or learns that the session is dead, ends the streak.
 */
function recordUnavailable(db: Db, now: () => number = Date.now): LoginStreakVerdict {
  const repo = new LoginStreakRepository(db);
  const t = now();
  const streak = DatabaseAdapter.transaction(db, () => {
    const next = LoginFailureService.nextStreak(repo.get(), t);
    repo.save(next);
    return next;
  });
  return { streak, backoffMs: LoginFailureService.backoffMs(streak.failures), report: LoginFailureService.shouldReport(streak, t) };
}

/** Returns the streak that ended (null when there was none). */
function end(db: Db): LoginStreak | null {
  return new LoginStreakRepository(db).clear();
}

/** The streak running now (null when the last login reached Zalo). Read-only. */
function current(db: Db): LoginStreak | null {
  return new LoginStreakRepository(db).get();
}

export const TrackLoginStreakUseCase = { recordUnavailable, end, current } as const;
