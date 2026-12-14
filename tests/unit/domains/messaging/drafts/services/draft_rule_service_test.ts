import { test } from "node:test";
import assert from "node:assert/strict";
import { DraftRuleService } from "../../../../../../src/domains/messaging/drafts/services/draft_rule_service.ts";

test("short codes avoid look-alikes and taken codes, and still end when random keeps drawing taken ones", () => {
  const code = DraftRuleService.shortCode(new Set(), () => 0.5);
  assert.match(code, /^[ACDEFHJKMNPRTVWXY3479]{3}$/);
  assert.match(code, /[0-9]/, "a code always has a digit, so a word is never a code");
  // random always draws "AAA" (no digit, so never a code): after the misses, the first free code with a digit, in order
  assert.equal(DraftRuleService.shortCode(new Set(["AA3"]), () => 0), "AA4");
});
