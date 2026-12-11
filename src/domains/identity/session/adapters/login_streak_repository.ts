import type { Db } from "../../../../core/database/database_adapter.ts";
import type { LoginStreak } from "../models/login_streak_model.ts";

type Row = Record<string, unknown>;

const toStreak = (r: Row): LoginStreak => ({
  failures: Number(r.failures), firstFailedAt: Number(r.first_failed_at), lastFailedAt: Number(r.last_failed_at),
});

/** Owns `login_unavailable_streak`: the one current streak of failed logins (callers hold the transaction). */
export class LoginStreakRepository {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  get(): LoginStreak | null {
    const r = this.db.prepare("SELECT * FROM login_unavailable_streak WHERE id = 1").get() as Row | undefined;
    return r ? toStreak(r) : null;
  }

  save(s: LoginStreak): void {
    this.db.prepare(`
      INSERT INTO login_unavailable_streak (id, failures, first_failed_at, last_failed_at) VALUES (1, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET failures = excluded.failures, first_failed_at = excluded.first_failed_at, last_failed_at = excluded.last_failed_at`)
      .run(s.failures, s.firstFailedAt, s.lastFailedAt);
  }

  /** Returns the streak that ended, if any. */
  clear(): LoginStreak | null {
    const r = this.db.prepare("DELETE FROM login_unavailable_streak WHERE id = 1 RETURNING *").get() as Row | undefined;
    return r ? toStreak(r) : null;
  }
}
