import { test } from "node:test";
import assert from "node:assert/strict";
import { CloudReplyService } from "../../../../../../src/domains/messaging/drafts/services/cloud_reply_service.ts";

test("exactly two commands, read with case, diacritics and trailing punctuation folded (owner decision 2026-12-12)", () => {
  for (const t of ["ok", "OK", "Ok.", "ok!", " ok "]) assert.equal(CloudReplyService.command(t), "send", t);
  for (const t of ["huỷ", "hủy", "HUY", "huy", "bỏ", "Bỏ.", "bo", "BO!"]) assert.equal(CloudReplyService.command(t), "discard", t);
  // anything else is no command: near misses, old shortcuts, sentences, codes
  for (const t of ["oke", "okay", "ok nhé", "ok?", "Huỷ ?", "gửi", "gửi đi", "g", "x", "👍", "bỏ đi em", "K7M ok", "Khoảng 8h anh về", "", "!"]) {
    assert.equal(CloudReplyService.command(t), null, t);
  }
});

test("fold: lower case, no diacritics, đ → d, spaces collapsed, trailing punctuation dropped", () => {
  assert.equal(CloudReplyService.fold("  Zano   K7M4. "), "zano k7m4");
  assert.equal(CloudReplyService.fold("Đã HỦY!"), "da huy");
});

test("Zano-relay's own posts are recognised by their start, and a quoted notice names its code", () => {
  assert.equal(CloudReplyService.isOwnPost("Nháp K7M · Nhóm \"Gia đình\"\n» hi"), true);
  assert.equal(CloudReplyService.isOwnPost("Nháp K7M: đã gửi tới \"Gia đình\"."), true);
  assert.equal(CloudReplyService.isOwnPost("Zano-relay: có 3 nháp đang chờ."), true);
  assert.equal(CloudReplyService.isOwnPost("Nháp này hay đấy"), false);
  assert.equal(CloudReplyService.isOwnPost("ok"), false);
  assert.equal(CloudReplyService.codeInPost("Nháp K7M · Chat với \"Lan\"\n——\nhi"), "K7M");
  assert.equal(CloudReplyService.codeInPost("ghi chú của anh"), null);
  assert.equal(CloudReplyService.codeInPost(null), null);
});
