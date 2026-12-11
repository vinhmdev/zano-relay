import { test } from "node:test";
import assert from "node:assert/strict";
import { SearchQueryService } from "../../../../../../src/domains/messaging/messages/services/search_query_service.ts";

const { foldForSearch, toFtsQuery } = SearchQueryService;

test("query builder quotes tokens (no FTS syntax injection)", () => {
  // đ is folded here; tone marks (ẹ) are folded by the unicode61 tokenizer itself
  assert.equal(toFtsQuery('đẹp "OR" NOT'), '"dẹp" "OR" "NOT"*');
  assert.equal(toFtsQuery("   "), "");
  assert.equal(foldForSearch("Đường đi"), "Dường di");
});
