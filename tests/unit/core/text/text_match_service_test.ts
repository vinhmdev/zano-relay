import { test } from "node:test";
import assert from "node:assert/strict";
import { TextMatchService } from "../../../../src/core/text/text_match_service.ts";

const { fold, matchScore } = TextMatchService;

test("fold removes Vietnamese diacritics (including đ), case and extra spaces", () => {
  assert.equal(fold("  Nguyễn   Văn ĐẠT "), "nguyen van dat");
  assert.equal(fold("Đà Nẵng"), "da nang");
});

test("matchScore: exact 3, prefix 2, every word 1, none 0", () => {
  assert.equal(matchScore("nguyen van dat", "Nguyễn Văn Đạt"), 3);
  assert.equal(matchScore("nguyen", "Nguyễn Văn Đạt"), 2);
  assert.equal(matchScore("dat nguyen", "Nguyễn Văn Đạt"), 1);
  assert.equal(matchScore("bich", "Nguyễn Văn Đạt"), 0);
  assert.equal(matchScore("x", null), 0);
  assert.equal(matchScore("   ", "abc"), 0);
});
