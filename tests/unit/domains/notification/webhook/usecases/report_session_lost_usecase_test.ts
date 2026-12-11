import { test } from "node:test";
import assert from "node:assert/strict";
import { ReportSessionLostUseCase } from "../../../../../../src/domains/notification/webhook/usecases/report_session_lost_usecase.ts";
import { count, memoryDb } from "../../../../../support/database_fixture.ts";

test("login_unavailable never replaces an open real-loss incident, and the same kind is not reported twice (B1 c)", () => {
  const db = memoryDb();
  const sessions = new ReportSessionLostUseCase(db);
  const opened = sessions.open("login_failed");
  assert.equal(opened?.reason, "login_failed");
  assert.equal(sessions.open("login_unavailable"), null, "a real loss stays the open incident");
  assert.equal(sessions.open("kicked"), null, "one notification per real-loss incident");
  assert.equal(count(db, "session_incidents"), 1);
  assert.equal(count(db, "session_incidents", "resolved_at IS NULL AND reason = 'login_failed'"), 1);
  assert.equal(count(db, "webhook_deliveries"), 1, "nothing new is queued");

  // a second login_unavailable report while one is open adds nothing either
  sessions.resolve("connected");
  assert.equal(sessions.open("login_unavailable")?.reason, "login_unavailable");
  assert.equal(sessions.open("login_unavailable"), null);
  assert.equal(count(db, "webhook_deliveries"), 2);
});

test("listener_kicked is soft: a connect leaves it open, a stable connection ends it, and a real loss replaces it (listener kicked)", () => {
  const db = memoryDb();
  const sessions = new ReportSessionLostUseCase(db);
  const kicked = sessions.open("listener_kicked");
  assert.equal(kicked?.reason, "listener_kicked");
  assert.equal(sessions.open("listener_kicked"), null, "one notification per kicked spell");
  assert.deepEqual(sessions.resolve("connected"), [], "a connect that Zalo may drop at once proves nothing about the listener");
  assert.equal(count(db, "session_incidents", "resolved_at IS NULL"), 1);
  assert.deepEqual(sessions.resolve("stable").map((i) => i.reason), ["listener_kicked"]);
  assert.equal(count(db, "webhook_deliveries", "status = 'cancelled'"), 1, "its notification, never sent, is no longer true");

  // a real session loss replaces an open listener_kicked; listener_kicked never replaces a real loss
  sessions.open("listener_kicked");
  assert.equal(sessions.open("login_failed")?.reason, "login_failed");
  assert.equal(sessions.open("listener_kicked"), null);
  assert.equal(count(db, "session_incidents", "resolved_at IS NULL AND reason = 'login_failed'"), 1);
  assert.deepEqual(sessions.resolve("stable"), [], "only listener_kicked ends with a stable connection");
  assert.equal(sessions.resolve("connected").length, 1);
});
