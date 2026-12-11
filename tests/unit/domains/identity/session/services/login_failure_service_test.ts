import { test } from "node:test";
import assert from "node:assert/strict";
import { LoginFailureService } from "../../../../../../src/domains/identity/session/services/login_failure_service.ts";

/** Shaped like Node's fetch failure: TypeError "fetch failed" with the system error as its cause. */
const fetchFailed = (code: string) => new TypeError("fetch failed", { cause: Object.assign(new Error(`${code} wpa.chat.zalo.me`), { code }) });
/** Shaped like zca-js 2.4.0's ZaloApiError (name "ZcaApiError"). */
const zcaError = (message: string) => Object.assign(new Error(message), { name: "ZcaApiError", code: null });

test("network failures at login are transient: Zalo was not reached, the session is not judged (review 4)", () => {
  for (const code of ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"]) {
    assert.equal(LoginFailureService.isTransient(fetchFailed(code), null), true, code);
  }
  assert.equal(LoginFailureService.isTransient(new TypeError("fetch failed"), null), true, "fetch failed without a cause");
  assert.equal(LoginFailureService.isTransient(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }), null), true);
  assert.equal(LoginFailureService.isTransient(new SyntaxError("Unexpected token '<', \"<html>\" is not valid JSON"), 200), true, "captive portal page");
  // zca-js drops the status from "Failed to fetch login info: <statusText>": the recorded status decides
  for (const status of [500, 502, 503, 504, 408, 429]) {
    assert.equal(LoginFailureService.isTransient(zcaError("Failed to fetch login info: Bad Gateway"), status), true, String(status));
  }
});

test("Zalo rejecting the session is not transient: it is a session loss (review 4)", () => {
  assert.equal(LoginFailureService.isTransient(zcaError("Đăng nhập thất bại"), 200), false, "login info missing: expired or logged-out cookies");
  assert.equal(LoginFailureService.isTransient(zcaError("Failed to fetch server info: Invalid session"), 200), false);
  assert.equal(LoginFailureService.isTransient(zcaError("Khởi tạo ngữ cảnh thất bại."), 200), false);
  assert.equal(LoginFailureService.isTransient(zcaError("Missing required params"), null), false, "a broken session file");
  for (const status of [400, 401, 403, 404]) {
    assert.equal(LoginFailureService.isTransient(zcaError("Failed to fetch login info: Forbidden"), status), false, String(status));
  }
  assert.equal(LoginFailureService.isTransient(new TypeError("Cannot read properties of undefined"), null), false, "a TypeError that is not fetch's");
});

test("a streak of unreachable logins: counted, spaced out 1, 2, 5, 10, then 15 min, reported past 30 min or 15 runs (review round 2, 1)", () => {
  const { nextStreak, backoffMs, shouldReport } = LoginFailureService;
  const MIN = 60_000;
  const T = 1_800_000_000_000;
  let s = nextStreak(null, T);
  assert.deepEqual(s, { failures: 1, firstFailedAt: T, lastFailedAt: T });
  s = nextStreak(s, T + 2 * MIN);
  assert.deepEqual(s, { failures: 2, firstFailedAt: T, lastFailedAt: T + 2 * MIN });
  // more than an hour since the last failure: the daemon was not retrying meanwhile, a new streak
  assert.deepEqual(nextStreak(s, T + 63 * MIN), { failures: 1, firstFailedAt: T + 63 * MIN, lastFailedAt: T + 63 * MIN });
  // a clock that went backwards starts over rather than reporting at once
  assert.equal(nextStreak(s, T - MIN).failures, 1);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 50].map(backoffMs), [1, 2, 5, 10, 15, 15, 15].map((m) => m * MIN));
  assert.equal(shouldReport({ failures: 5, firstFailedAt: T, lastFailedAt: T + 29 * MIN }, T + 29 * MIN), false);
  assert.equal(shouldReport({ failures: 6, firstFailedAt: T, lastFailedAt: T + 30 * MIN }, T + 30 * MIN), true, "30 min since the first failure");
  assert.equal(shouldReport({ failures: 14, firstFailedAt: T, lastFailedAt: T + MIN }, T + MIN), false);
  assert.equal(shouldReport({ failures: 15, firstFailedAt: T, lastFailedAt: T + MIN }, T + MIN), true, "15 runs in a row");
  // with the launchd backoff, the 6th run (after 1+2+5+10+15 = 33 min) is the first to report
  let t = T;
  let streak = nextStreak(null, t);
  const reported: boolean[] = [shouldReport(streak, t)];
  for (let run = 2; run <= 7; run++) {
    t += backoffMs(streak.failures);
    streak = nextStreak(streak, t);
    reported.push(shouldReport(streak, t));
  }
  assert.deepEqual(reported, [false, false, false, false, false, true, true]);
});
