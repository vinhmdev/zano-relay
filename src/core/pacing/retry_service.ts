export type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export interface RetryOptions {
  retries: number;
  baseDelayMs: number;
  maxDelayMs?: number;
  sleep?: Sleep;
  /** Return false to fail fast (e.g. "no more data" codes). */
  shouldRetry?: (err: unknown, attempt: number) => boolean;
  onRetry?: (err: unknown, attempt: number, delayMs: number) => void;
  random?: () => number;
}

/** Exponential backoff with full jitter: delay = rand(0.5..1) * min(max, base * 2^attempt). */
async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions): Promise<T> {
  const sleep = opts.sleep ?? realSleep;
  const random = opts.random ?? Math.random;
  const max = opts.maxDelayMs ?? 60_000;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= opts.retries || (opts.shouldRetry && !opts.shouldRetry(err, attempt))) throw err;
      const exp = Math.min(max, opts.baseDelayMs * 2 ** attempt);
      const delay = Math.round(exp * (0.5 + random() / 2));
      opts.onRetry?.(err, attempt + 1, delay);
      await sleep(delay);
    }
  }
}

/** Retries with exponential backoff and jitter; realSleep is the timer-based default sleep. */
export const RetryService = { withRetry, realSleep } as const;
