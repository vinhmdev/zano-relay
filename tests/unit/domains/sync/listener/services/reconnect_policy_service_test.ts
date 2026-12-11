import { test } from "node:test";
import assert from "node:assert/strict";
import { ReconnectPolicyService } from "../../../../../../src/domains/sync/listener/services/reconnect_policy_service.ts";

const { delayMs, wasStable, isRefusedConnect, recordRefusedConnect, looksKicked } = ReconnectPolicyService;
const DEFAULTS = { baseMs: 5_000, maxMs: 600_000 };

test("backoff: 5 s doubling to the 10 min cap, jitter 50–100 % of the step, never below 1 ms", () => {
  const top = (n: number) => delayMs(n, DEFAULTS, 0.999999);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 50].map(top), [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000, 600_000, 600_000, 600_000]);
  assert.equal(delayMs(1, DEFAULTS, 0), 2_500);
  assert.equal(delayMs(9, DEFAULTS, 0), 300_000);
  assert.equal(delayMs(0, DEFAULTS, 0.999999), 5_000, "a zero count is treated as the first attempt");
  assert.equal(delayMs(1, { baseMs: 0, maxMs: 0 }, 0), 1);
});

test("a connection is stable after stableMs", () => {
  assert.equal(wasStable(null, 60_000), false, "never connected");
  assert.equal(wasStable(59_999, 60_000), false);
  assert.equal(wasStable(60_000, 60_000), true);
});

test("only the observed refusal counts toward kicked: 1006 within 5 s of connecting, 3 times inside 2 min (review finding 3)", () => {
  assert.equal(isRefusedConnect(2, 1006), true, "the 1–2 ms 1006 of the 2026-12-10 log");
  assert.equal(isRefusedConnect(null, 1006), false, "never connected");
  assert.equal(isRefusedConnect(5_000, 1006), false, "worked for a while");
  for (const code of [1000, 1001, 1011, 4000]) assert.equal(isRefusedConnect(2, code), false, `code ${code}: network trouble, not a kick`);
  let at: number[] = [];
  for (const t of [0, 10_000, 30_000]) at = recordRefusedConnect(at, t);
  assert.equal(looksKicked(at), true, "three inside the window");
  let spread: number[] = [];
  for (const t of [0, 70_000, 140_000]) spread = recordRefusedConnect(spread, t);
  assert.deepEqual(spread, [70_000, 140_000], "the first one left the 2 min window");
  assert.equal(looksKicked(spread), false);
});
