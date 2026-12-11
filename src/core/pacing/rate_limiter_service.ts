import { RetryService, type Sleep } from "./retry_service.ts";

/**
 * Serialises calls and keeps at least `minIntervalMs` between the start of two calls,
 * so the account never hammers Zalo regardless of how the services are written.
 * Concurrent callers (e.g. several MCP tool calls at once sharing one limiter) queue up and
 * are released one interval apart, in arrival order.
 */
export class RateLimiterService {
  private last: number | null = null;
  private tail: Promise<void> = Promise.resolve();
  private readonly minIntervalMs: number;
  private readonly sleep: Sleep;
  private readonly now: () => number;
  constructor(minIntervalMs: number, sleep: Sleep = RetryService.realSleep, now: () => number = Date.now) {
    this.minIntervalMs = minIntervalMs;
    this.sleep = sleep;
    this.now = now;
  }
  wait(): Promise<void> {
    const turn = this.tail.then(() => this.waitTurn());
    this.tail = turn.catch(() => undefined);
    return turn;
  }

  private async waitTurn(): Promise<void> {
    if (this.last !== null) {
      const elapsed = this.now() - this.last;
      if (elapsed < this.minIntervalMs) await this.sleep(this.minIntervalMs - elapsed);
    }
    this.last = this.now();
  }
}
