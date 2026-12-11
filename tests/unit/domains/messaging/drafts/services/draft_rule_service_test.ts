import { test } from "node:test";
import assert from "node:assert/strict";
import { DraftRuleService } from "../../../../../../src/domains/messaging/drafts/services/draft_rule_service.ts";

test("short codes avoid look-alikes and taken codes, and still end when random keeps drawing taken ones", () => {
  const code = DraftRuleService.shortCode(new Set(), () => 0.5);
  assert.match(code, /^[ACDEFHJKMNPRTVWXY3479]{3}$/);
  // random always draws "AAA": after the misses, the first free code in order
  assert.equal(DraftRuleService.shortCode(new Set(["AAA"]), () => 0), "AAC");
});
