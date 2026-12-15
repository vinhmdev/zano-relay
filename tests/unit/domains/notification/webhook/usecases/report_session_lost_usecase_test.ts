import { test } from "node:test";
import assert from "node:assert/strict";
import { ReportSessionLostUseCase } from "../../../../../../src/domains/notification/webhook/usecases/report_session_lost_usecase.ts";
import type { PingTarget } from "../../../../../../src/domains/notification/webhook/models/ping_target_model.ts";
import { count, memoryDb } from "../../../../../support/database_fixture.ts";

const target = (targetId: string, over: Partial<PingTarget> = {}): PingTarget => ({
  targetId, version: 1, kind: "custom", label: targetId, url: "https://hooks.example/x", events: ["zalo.messages", "zalo.session_lost"], isEnabled: true, lastTest: null, ...over,
});

test("an incident queues one row per enabled target that wants it, and closing it cancels them all; with no target the incident is still recorded", () => {
  const db = memoryDb();
  const sessions = new ReportSessionLostUseCase(db, () => [target("a"), target("off", { isEnabled: false }), target("messages", { events: ["zalo.messages"] }), target("b")]);
  sessions.open("login_failed");
  assert.deepEqual(db.prepare("SELECT target_id FROM webhook_deliveries ORDER BY id").all().map((r) => r.target_id), ["a", "b"]);
  assert.equal(count(db, "(SELECT DISTINCT json_extract(payload_json, '$.delivery_id') FROM webhook_deliveries)"), 1, "the receiver-visible id is the same");
  sessions.resolve("connected");
  assert.equal(count(db, "webhook_deliveries", "status = 'cancelled'"), 2);

  const none = memoryDb();
  assert.equal(new ReportSessionLostUseCase(none, () => []).open("login_failed")?.reason, "login_failed");
  assert.equal(count(none, "webhook_deliveries"), 0);
});

test("login_unavailable never replaces an open real-loss incident, and the same kind is not reported twice (B1 c)", () => {
  const db = memoryDb();
  const sessions = new ReportSessionLostUseCase(db, () => [target("a")]);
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
  const sessions = new ReportSessionLostUseCase(db, () => [target("a")]);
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
