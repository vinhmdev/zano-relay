/**
 * Consecutive daemon runs whose login could not reach Zalo (LoginUnavailableError), stored in
 * `login_unavailable_streak` (ADR-0004 §7).
 */
export interface LoginStreak {
  /** consecutive failed runs, this one included */
  failures: number;
  firstFailedAt: number;
  lastFailedAt: number;
}

/** What the daemon does after recording one more failed run. */
export interface LoginStreakVerdict {
  streak: LoginStreak;
  /** wait this long before exiting (under launchd), so the next login comes later each time */
  backoffMs: number;
  /** the streak is past the threshold: open (or keep) a `login_unavailable` session incident */
  report: boolean;
}
