import type { LoginStreak } from "../models/login_streak_model.ts";

/**
 * Waits before a daemon run that could not reach Zalo exits (under launchd), by the streak's length:
 * 1 min, 2, 5, 10, then 15 min for every later run. launchd restarts the job at once when it ran
 * longer than its ThrottleInterval (60 s), so this is the spacing between logins.
 */
const LOGIN_UNAVAILABLE_BACKOFF_MS = [60_000, 120_000, 300_000, 600_000, 900_000] as const;
/**
 * Past either limit the owner is told (a `login_unavailable` session incident): 30 minutes since the
 * streak's first failure (about the 6th run with the backoff above), or 15 runs in a row (a daemon
 * run without --launchd, which does not wait).
 */
const LOGIN_UNAVAILABLE_REPORT_AFTER = { ms: 30 * 60_000, runs: 15 } as const;
/** A failure this long after the previous one starts a new streak (the daemon was not retrying meanwhile). */
const STREAK_GAP_MS = 3_600_000;

/** The streak after one more failed run at `t`. */
function nextStreak(prev: LoginStreak | null, t: number): LoginStreak {
  if (!prev || t - prev.lastFailedAt > STREAK_GAP_MS || t < prev.lastFailedAt) return { failures: 1, firstFailedAt: t, lastFailedAt: t };
  return { failures: prev.failures + 1, firstFailedAt: prev.firstFailedAt, lastFailedAt: t };
}

function backoffMs(failures: number): number {
  const steps = LOGIN_UNAVAILABLE_BACKOFF_MS;
  return steps[Math.min(Math.max(failures, 1), steps.length) - 1] ?? 900_000;
}

function shouldReport(s: LoginStreak, t: number): boolean {
  return s.failures >= LOGIN_UNAVAILABLE_REPORT_AFTER.runs || t - s.firstFailedAt >= LOGIN_UNAVAILABLE_REPORT_AFTER.ms;
}

/**
 * Node/undici error codes meaning "Zalo could not be reached", not "Zalo said no". Found on the error
 * itself or anywhere in its `cause` chain (fetch wraps them: TypeError "fetch failed" → cause.code).
 */
const NETWORK_CODES = new Set([
  "ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "ECONNREFUSED", "ECONNRESET", "ECONNABORTED", "ETIMEDOUT", "ENETUNREACH",
  "ENETDOWN", "EHOSTUNREACH", "EHOSTDOWN", "EPIPE", "ENOTCONN", "EADDRNOTAVAIL", "CERT_HAS_EXPIRED",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "SELF_SIGNED_CERT_IN_CHAIN", "DEPTH_ZERO_SELF_SIGNED_CERT",
]);

/** HTTP statuses during login that say "try again later" (the server's problem, or a rate limit). */
const isTransientHttpStatus = (s: number): boolean => s === 408 || s === 429 || (s >= 500 && s < 600);

/**
 * Whether a failed login with the saved session is a transient failure to reach Zalo, rather than
 * Zalo rejecting the session. zca-js 2.4.0 (`Zalo.loginCookie` → `apis/login.js`) gives these signals:
 *
 * Transient (the session may be fine; retry later):
 * - fetch could not complete: `TypeError: fetch failed`, or a system/undici error code anywhere in the
 *   cause chain (DNS, refused, reset, timeout, unreachable network, TLS interception such as a captive
 *   portal), or an `AbortError` / `TimeoutError`;
 * - the last HTTP response during login was 408, 429 or 5xx (getLoginInfo / getServerInfo throw
 *   `ZaloApiError("Failed to fetch … info: <statusText>")` without the status, so the caller records it);
 * - a `SyntaxError`: a 2xx answer that is not JSON (a captive portal page), raised by `response.json()`.
 *
 * Rejected (a session loss; the owner must `login --force`): everything else, notably
 * `ZaloApiError("Đăng nhập thất bại")` (login info missing: expired or logged-out cookies),
 * `"Failed to fetch server info: <error_message>"`, `"Khởi tạo ngữ cảnh thất bại."`,
 * `"Missing required params"` (a broken session file) and HTTP 4xx other than 408/429.
 */
function isTransient(err: unknown, lastHttpStatus: number | null): boolean {
  if (lastHttpStatus !== null && isTransientHttpStatus(lastHttpStatus)) return true;
  for (let e: unknown = err, depth = 0; e && typeof e === "object" && depth < 6; e = (e as { cause?: unknown }).cause, depth++) {
    const { name, message, code } = e as { name?: unknown; message?: unknown; code?: unknown };
    if (typeof code === "string" && (NETWORK_CODES.has(code) || code.startsWith("UND_ERR_"))) return true;
    if (name === "AbortError" || name === "TimeoutError" || name === "SyntaxError") return true;
    if (name === "TypeError" && message === "fetch failed") return true;
  }
  return false;
}

/**
 * Telling "Zalo unreachable" from "session rejected" when logging in with the saved session, and the
 * rules for a streak of unreachable logins (pure).
 */
export const LoginFailureService = { isTransient, nextStreak, backoffMs, shouldReport } as const;
