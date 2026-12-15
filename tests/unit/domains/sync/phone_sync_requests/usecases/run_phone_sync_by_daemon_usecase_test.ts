import { test } from "node:test";
import assert from "node:assert/strict";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { SaveAccountUseCase } from "../../../../../../src/domains/identity/account/index.ts";
import { ListenerLeaseRepository } from "../../../../../../src/domains/sync/listener_leases/index.ts";
import { RunPhoneSyncByDaemonUseCase } from "../../../../../../src/domains/sync/phone_sync_requests/usecases/run_phone_sync_by_daemon_usecase.ts";
import { ServePhoneSyncRequestsUseCase } from "../../../../../../src/domains/sync/phone_sync_requests/usecases/serve_phone_sync_requests_usecase.ts";
import { memoryDb } from "../../../../../support/database_fixture.ts";

function setup(holder: "daemon" | "listen" | null) {
  const db = memoryDb();
  const accountId = new SaveAccountUseCase(db).ensureAccount("7001000000000000001");
  if (holder) new ListenerLeaseRepository(db).acquire(accountId, { holderId: holder, holderKind: holder, pid: process.pid, hostname: "test" });
  return db;
}

test("isDaemonListening: only a live daemon on the lease (not listen, not nobody)", () => {
  assert.equal(new RunPhoneSyncByDaemonUseCase(setup("daemon")).isDaemonListening(), true);
  assert.equal(new RunPhoneSyncByDaemonUseCase(setup("listen")).isDaemonListening(), false);
  assert.equal(new RunPhoneSyncByDaemonUseCase(setup(null)).isDaemonListening(), false);
});

test("the CLI's phone sync is queued for the daemon, which runs it over its own listener; the CLI waits for the result", async () => {
  const db = setup("daemon");
  const serve = new ServePhoneSyncRequestsUseCase(db, async () => ({ status: "done", result: { phone_conversations: 4, messages_new: 9 }, stoppedBecause: null }), LoggerAdapter.silentLogger);
  // the "daemon" serves the queue between two polls of the waiting CLI
  const r = await new RunPhoneSyncByDaemonUseCase(db, { sleep: async () => { await serve.serveOnce(); }, pollMs: 1 }).execute(1_700_000_000_000);
  assert.equal(r.status, "done");
  assert.equal(r.runBy, "daemon");
  assert.deepEqual(r.result, { phone_conversations: 4, messages_new: 9 });
});

test("Ctrl+C ends the waiting only: the request stays queued for the daemon", async () => {
  const db = setup("daemon");
  const stop = new AbortController();
  const r = await new RunPhoneSyncByDaemonUseCase(db, { sleep: async () => { stop.abort(); }, pollMs: 1 }).execute(1, stop.signal);
  assert.equal(r.status, "queued");
});
