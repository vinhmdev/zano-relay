import { DatabaseAdapter, type Db } from "../database/database_adapter.ts";
import { RetryService, type Sleep } from "./retry_service.ts";

/**
 * Keeps Zalo API calls ≥ `minIntervalMs` apart across every process that shares the database
 * (several stdio MCP instances, the daemon, `sync`). Each caller reserves the next free slot in
 * `pacing_slots` inside BEGIN IMMEDIATE, then sleeps until its slot. Concurrent callers, in one
 * process or several, therefore get distinct slots one interval apart.
 * Same `wait()` contract as RateLimiterService, so either can pace a use case.
 */
export class SharedPacingAdapter {
  private readonly db: Db;
  private readonly scope: string;
  private readonly minIntervalMs: number;
  private readonly sleep: Sleep;
  private readonly now: () => number;

  constructor(db: Db, scope: string, minIntervalMs: number, sleep: Sleep = RetryService.realSleep, now: () => number = Date.now) {
    this.db = db;
    this.scope = scope;
    this.minIntervalMs = minIntervalMs;
    this.sleep = sleep;
    this.now = now;
  }

  /** Reserve the next slot; returns its epoch ms. */
  reserve(): number {
    return DatabaseAdapter.transaction(this.db, () => {
      const row = this.db.prepare("SELECT next_slot_at FROM pacing_slots WHERE scope = ?").get(this.scope) as { next_slot_at: number } | undefined;
      const slot = Math.max(this.now(), row ? Number(row.next_slot_at) : 0);
      this.db.prepare(`INSERT INTO pacing_slots (scope, next_slot_at) VALUES (?, ?)
                       ON CONFLICT (scope) DO UPDATE SET next_slot_at = excluded.next_slot_at`).run(this.scope, slot + this.minIntervalMs);
      return slot;
    });
  }

  /**
   * Sleeps 1 ms past the slot: a timer may fire up to 1 ms early, which would leave a gap just under the interval
   * (QA df55bfe #7). After the sleep the next free slot is pushed to at least now + interval, so the next call counts
   * from when this one really goes out, not from its slot: a late wake no longer shortens the gap that follows.
   */
  async wait(): Promise<void> {
    const delay = this.reserve() - this.now();
    if (delay > 0) await this.sleep(delay + 1);
    this.markCalled();
  }

  /** This call goes out now: no later slot may be closer than one interval to it. */
  private markCalled(): void {
    DatabaseAdapter.transaction(this.db, () => {
      this.db.prepare("UPDATE pacing_slots SET next_slot_at = MAX(next_slot_at, ?) WHERE scope = ?").run(this.now() + this.minIntervalMs, this.scope);
    });
  }
}
