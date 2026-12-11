/** What to do with one attempt's outcome. */
export type DeliveryVerdict = "delivered" | "retry" | "permanent";

/** First retry after 5 s, doubling, capped at 15 min (before jitter). */
const BACKOFF_BASE_MS = 5_000;
const BACKOFF_CAP_MS = 15 * 60_000;
/** A Retry-After further away than this is shortened to it; one sooner than 1 s is raised to it. */
const RETRY_AFTER_MAX_MS = 60 * 60_000;
const RETRY_AFTER_MIN_MS = 1_000;

/**
 * 2xx = delivered. 408, 429 and 5xx = try again later. Anything else (other 4xx, and 1xx/3xx: a
 * redirect is never followed, the URL must point at the receiver itself) = permanent failure.
 */
function classify(httpStatus: number): DeliveryVerdict {
  if (httpStatus >= 200 && httpStatus < 300) return "delivered";
  if (httpStatus === 408 || httpStatus === 429 || (httpStatus >= 500 && httpStatus < 600)) return "retry";
  return "permanent";
}

/**
 * Delay before attempt `attempt + 1`, after `attempt` failed ones (≥ 1): exponential with jitter
 * between 50 % and 100 % of the step, so receivers coming back up are not hit in lockstep.
 * `random` is in [0, 1).
 */
function backoffMs(attempt: number, random: number): number {
  const step = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1));
  return Math.round(step * (0.5 + 0.5 * Math.min(Math.max(random, 0), 1)));
}

/** Retry-After (RFC 9110 §10.2.3): delay-seconds or an HTTP-date. null when absent or unreadable. */
function retryAfterMs(header: string | null, now: number): number | null {
  if (header === null) return null;
  const v = header.trim();
  let ms: number;
  if (/^\d+$/.test(v)) ms = Number(v) * 1000;
  else {
    const at = Date.parse(v);
    if (Number.isNaN(at)) return null;
    ms = at - now;
  }
  return Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, ms));
}

/** When the next attempt may start: the server's Retry-After when it sent one, else the backoff. */
function nextAttemptAt(now: number, attempt: number, retryAfterHeader: string | null, random: number): number {
  return now + (retryAfterMs(retryAfterHeader, now) ?? backoffMs(attempt, random));
}

/** Retry and backoff rules of webhook deliveries (pure). */
export const DeliveryPolicyService = { classify, backoffMs, retryAfterMs, nextAttemptAt } as const;
