import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { RetryService } from "../../../../src/core/pacing/retry_service.ts";

const { withRetry } = RetryService;

describe("retry and rate limiting", () => {
  test("withRetry stops on shouldRetry=false", async () => {
    let n = 0;
    await assert.rejects(() => withRetry(async () => { n++; throw new Error("x"); }, { retries: 5, baseDelayMs: 1, sleep: async () => {}, shouldRetry: () => false }));
    assert.equal(n, 1);
  });
});
