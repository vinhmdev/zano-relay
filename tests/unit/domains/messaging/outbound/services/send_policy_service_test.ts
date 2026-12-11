import { test } from "node:test";
import assert from "node:assert/strict";
import { REACTION_NAMES } from "../../../../../../src/domains/messaging/outbound/models/reaction_name_model.ts";
import { SendPolicyService } from "../../../../../../src/domains/messaging/outbound/services/send_policy_service.ts";

const target = { zaloThreadId: "4001000000000000501" };
const allowed = (threads: string[]) => ({ zaloThreadIds: new Set(threads) });

test("nothing allowed by default; only Zalo thread ids match (review important 3)", () => {
  assert.equal(SendPolicyService.isAllowed(allowed([]), target), false);
  assert.equal(SendPolicyService.isAllowed(allowed(["4001000000000000501"]), target), true);
  assert.equal(SendPolicyService.isAllowed(allowed(["400100000000000050"]), target), false);
});

test("allowlist entries: digits are a Zalo thread id (never a local conversation_id), names, user:/group: prefixes (review round 2, important 2)", () => {
  assert.equal(SendPolicyService.parseEntry("  "), null);
  assert.deepEqual(SendPolicyService.parseEntry(" 4001000000000000501 "), { kind: "id", raw: "4001000000000000501", zaloThreadId: "4001000000000000501" });
  assert.deepEqual(SendPolicyService.parseEntry("Gia đình"), { kind: "name", raw: "Gia đình", name: "Gia đình", threadType: null });
  assert.deepEqual(SendPolicyService.parseEntry("group: Gia đình"), { kind: "name", raw: "group: Gia đình", name: "Gia đình", threadType: "group" });
  assert.deepEqual(SendPolicyService.parseEntry("user:An"), { kind: "name", raw: "user:An", name: "An", threadType: "user" });
});

test("raw (the allowlist_bindings key) is the trimmed entry, so padding in config.yaml never makes a second binding (polish nit 2)", () => {
  assert.deepEqual(SendPolicyService.parseEntry("  Gia đình \t"), { kind: "name", raw: "Gia đình", name: "Gia đình", threadType: null });
  assert.deepEqual(SendPolicyService.parseEntry(" group: Gia đình  "), { kind: "name", raw: "group: Gia đình", name: "Gia đình", threadType: "group" });
});

test("reaction names map to zca-js icons; none clears", () => {
  assert.equal(SendPolicyService.reactionIcon("heart"), "/-heart");
  assert.equal(SendPolicyService.reactionIcon("like"), "/-strong");
  assert.equal(SendPolicyService.reactionIcon("none"), "");
  assert.ok(REACTION_NAMES.includes("haha"));
});
