import { test } from "node:test";
import assert from "node:assert/strict";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { AccountSyncBusyError, type AccountSyncSummary } from "../../../../../../src/domains/sync/account_sync/models/account_sync_summary_model.ts";
import { PeriodicSyncUseCase } from "../../../../../../src/domains/sync/account_sync/usecases/periodic_sync_usecase.ts";
import type { SyncTarget } from "../../../../../../src/domains/sync/account_sync/usecases/sync_now_usecase.ts";
import { emptyIngestCounters } from "../../../../../../src/domains/sync/ingest/models/ingest_counters_model.ts";

const summary = (): AccountSyncSummary => ({ accountId: 1, friends: 2, groups: 1, members: 3, groupHistoryPages: 1, phoneConversations: 0, phoneConversationsWithoutMessages: 0, phoneUnresolved: 0, phoneConversationsReceived: 0, phoneMessagesSkipped: 0, phonePartsFailed: 0, phoneStoppedBecause: null, phoneTooManyNotStored: false, apiCalls: 4, ingest: emptyIngestCounters(), errors: [] });

function harness(outcomes: Array<"ok" | "busy" | "fail">) {
  const planned: number[] = [];
  const targets: SyncTarget[] = [];
  let release: (() => void) | null = null;
  const sync = {
    execute: (t: SyncTarget) => {
      targets.push(t);
      const next = outcomes.shift() ?? "ok";
      return new Promise<AccountSyncSummary>((resolve, reject) => {
        release = () => (next === "ok" ? resolve(summary()) : reject(next === "busy" ? new AccountSyncBusyError("busy") : new Error("network")));
      });
    },
  };
  const schedule = (_fn: () => void, ms: number) => {
    planned.push(ms);
    return setTimeout(() => {}, 0);
  };
  const p = new PeriodicSyncUseCase(sync, LoggerAdapter.silentLogger, {
    intervalMs: 6 * 3_600_000, scopes: ["contacts", "groups"], firstRunDelayMs: 60_000, backoffBaseMs: 300_000, busyRetryMs: 600_000,
  }, schedule);
  return { p, planned, targets, finish: () => release?.() };
}

test("first run after the start delay, then every interval; scopes come from the config", async () => {
  const h = harness(["ok"]);
  h.p.start();
  assert.deepEqual(h.planned, [60_000]);
  const run = h.p.runOnce();
  h.finish();
  assert.equal(await run, "done");
  assert.deepEqual(h.targets, [{ kind: "scopes", scopes: ["contacts", "groups"] }]);
  assert.deepEqual(h.planned, [60_000, 6 * 3_600_000]);
  await h.p.stop();
});

test("never two runs at once: a second call joins the running one", async () => {
  const h = harness(["ok"]);
  const a = h.p.runOnce();
  const b = h.p.runOnce();
  assert.equal(a, b);
  assert.equal(h.targets.length, 1);
  h.finish();
  await a;
  await h.p.stop();
});

test("failures back off exponentially (capped at the interval); another process's sync is waited out", async () => {
  const h = harness(["fail", "fail", "busy", "ok", "fail"]);
  for (const expected of ["error", "error", "busy", "done", "error"]) {
    const run = h.p.runOnce();
    h.finish();
    assert.equal(await run, expected);
  }
  assert.deepEqual(h.planned, [300_000, 600_000, 600_000, 6 * 3_600_000, 300_000], "the failure count resets after a success");
  await h.p.stop();
});

test("stop() cancels the schedule and waits for a run in progress", async () => {
  const h = harness(["ok"]);
  const run = h.p.runOnce();
  let stopped = false;
  const stopping = h.p.stop().then(() => { stopped = true; });
  await new Promise((r) => setImmediate(r));
  assert.equal(stopped, false);
  h.finish();
  await run;
  await stopping;
  assert.equal(stopped, true);
  assert.deepEqual(h.planned, [], "nothing scheduled after stop");
});
