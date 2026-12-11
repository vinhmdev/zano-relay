import { test } from "node:test";
import assert from "node:assert/strict";
import { DeliveryPolicyService } from "../../../../../../src/domains/notification/webhook/services/delivery_policy_service.ts";

const { classify, backoffMs, retryAfterMs, nextAttemptAt } = DeliveryPolicyService;

test("2xx delivered; 408, 429 and 5xx retried; every other status is permanent (redirects are not followed)", () => {
  for (const s of [200, 201, 202, 204, 299]) assert.equal(classify(s), "delivered", String(s));
  for (const s of [408, 429, 500, 502, 503, 504, 599]) assert.equal(classify(s), "retry", String(s));
  for (const s of [100, 301, 302, 307, 400, 401, 403, 404, 410, 413, 422]) assert.equal(classify(s), "permanent", String(s));
});

test("backoff doubles from 5 s, is capped at 15 min, and jitters between 50 % and 100 % of the step", () => {
  assert.equal(backoffMs(1, 0.999999), 5000);
  assert.equal(backoffMs(1, 0), 2500);
  assert.equal(backoffMs(2, 0.999999), 10_000);
  assert.equal(backoffMs(4, 0.999999), 40_000);
  assert.equal(backoffMs(30, 0.999999), 900_000);
  assert.equal(backoffMs(30, 0), 450_000);
  for (let i = 0; i < 50; i++) {
    const d = backoffMs(3, Math.random());
    assert.ok(d >= 10_000 && d <= 20_000, String(d));
  }
});

test("Retry-After: seconds or an HTTP-date, clamped to [1 s, 1 h]; unreadable is ignored", () => {
  const now = Date.UTC(2026, 11, 9, 10, 0, 0);
  assert.equal(retryAfterMs("120", now), 120_000);
  assert.equal(retryAfterMs(" 0 ", now), 1000);
  assert.equal(retryAfterMs("999999", now), 3_600_000);
  assert.equal(retryAfterMs(new Date(now + 30_000).toUTCString(), now), 30_000);
  assert.equal(retryAfterMs("soon", now), null);
  assert.equal(retryAfterMs(null, now), null);
  // the header wins over the backoff when present
  assert.equal(nextAttemptAt(now, 1, "60", 0.5), now + 60_000);
  assert.equal(nextAttemptAt(now, 1, null, 0.999999), now + 5000);
});
