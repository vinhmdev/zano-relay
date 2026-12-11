import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { RateLimiterService as RateLimiter } from "../../../../src/core/pacing/rate_limiter_service.ts";

describe("retry and rate limiting", () => {
  test("RateLimiter spaces calls", async () => {
    let t = 0;
    const waits: number[] = [];
    const rl = new RateLimiter(1000, async (ms) => { waits.push(ms); t += ms; }, () => t);
    await rl.wait();
    t += 200;
    await rl.wait();
    await rl.wait();
    assert.deepEqual(waits, [800, 1000]);
  });
});
