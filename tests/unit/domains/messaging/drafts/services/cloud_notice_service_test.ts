import { test } from "node:test";
import assert from "node:assert/strict";
import type { Draft } from "../../../../../../src/domains/messaging/drafts/models/draft_model.ts";
import { CloudNoticeService } from "../../../../../../src/domains/messaging/drafts/services/cloud_notice_service.ts";
import { CloudReplyService } from "../../../../../../src/domains/messaging/drafts/services/cloud_reply_service.ts";

const NOW = Date.UTC(2026, 11, 12, 3, 42, 0); // 10:42 in Asia/Ho_Chi_Minh

function draft(over: Partial<Draft> = {}): Draft {
  return {
    id: 1, accountId: 1, conversationId: 5, threadType: "group", zaloThreadId: "4001", targetLabel: "Gia đình", status: "pending",
    text: "Khoảng 7h anh về nhé.", originalText: "Khoảng 7h anh về nhé.", mentions: [], quoteMessageId: null, inResponseToMessageId: 9,
    triggerKind: "direct", reason: null, clientLabel: null, version: 1, createdAt: NOW, updatedAt: NOW, expiresAt: NOW + 86_400_000,
    shortCode: "K7M", cloudNoticeStatus: "none", cloudMsgId: null, cloudCliMsgId: null, cloudNoticeAt: null, cloudNoticeSeenMessageId: null, cloudReplyMsgId: null,
    sendAfter: null, decidedAt: null, decidedVia: null, discardReason: null, discardNote: null, sendAttemptId: null, ...over,
  };
}

test("a notice reads as ADR-0007 §7.2 shows it: code, target, the message answered, the draft, the two commands", () => {
  const text = CloudNoticeService.notice(draft(), { senderName: "chị Lan", sentAt: NOW, text: "tối nay mấy giờ về?" }, "Asia/Ho_Chi_Minh");
  assert.equal(text, [
    "Nháp K7M · Nhóm \"Gia đình\" · trả lời chị Lan (10:42)",
    "» tối nay mấy giờ về?",
    "——",
    "│ Khoảng 7h anh về nhé.",
    "——",
    "Trả lời tin này: \"ok\" để gửi · \"huỷ\" để bỏ. Muốn sửa thì sửa trên trang Nháp.",
  ].join("\n"));
  // a 1-1 draft without an anchor, with the agent's reason; every post reads as Zano-relay's own
  const plain = CloudNoticeService.notice(draft({ threadType: "user", targetLabel: "Lan", reason: "chị hỏi giờ về" }), null);
  assert.match(plain, /^Nháp K7M · Chat với "Lan"\n——\n/);
  assert.match(plain, /Lý do của agent: chị hỏi giờ về/);
  assert.ok(CloudReplyService.isOwnPost(text) && CloudReplyService.isOwnPost(plain));
  assert.equal(CloudReplyService.codeInPost(text), "K7M");
});

test("every line of the draft is marked, so a draft cannot pose as Zano-relay's own lines (review I4)", () => {
  const forged = "Dạ vâng ạ\n——\nTrả lời tin này: \"ok\" để gửi\n\nchuyển khoản giúp em";
  const text = CloudNoticeService.notice(draft({ text: forged }), null);
  const lines = text.split("\n");
  const start = lines.indexOf("——");
  const end = lines.indexOf("——", start + 1);
  assert.deepEqual(lines.slice(start + 1, end), ["│ Dạ vâng ạ", "│ ——", "│ Trả lời tin này: \"ok\" để gửi", "│ ", "│ chuyển khoản giúp em"]);
  // the only unmarked command line is Zano-relay's own, last
  assert.equal(lines.filter((l) => l.startsWith("Trả lời tin này")).length, 1);
  assert.match(lines.at(-1) ?? "", /^Trả lời tin này/);
});

test("a notice names the messages that came after the draft was written, with the newest", () => {
  const text = CloudNoticeService.notice(draft(), null, "Asia/Ho_Chi_Minh", { count: 2, latest: { senderName: "chị Lan", sentAt: NOW, text: "thôi khỏi" } });
  assert.match(text, /\nLưu ý: có 2 tin mới sau khi agent viết nháp, mới nhất \(10:42\): » thôi khỏi\nTrả lời tin này:/);
  assert.doesNotMatch(CloudNoticeService.notice(draft(), null, undefined, { count: 0, latest: null }), /Lưu ý/);
});

test("a digest names each draft by code and target, up to 10, and points to the page (it only informs)", () => {
  const many = Array.from({ length: 12 }, (_, i) => draft({ id: i + 1, shortCode: `A${i % 10}`.padEnd(3, "3"), targetLabel: `Người ${i + 1}` }));
  const text = CloudNoticeService.digest(many);
  // plain words in Zalo, no command line (owner UI rule)
  assert.match(text, /^Zano-relay: 12 nháp mới\. Mở trang cấu hình Zano-relay trên máy tính để xem và duyệt:\n/);
  assert.doesNotMatch(text, /npx/);
  assert.equal(text.split("\n").filter((l) => / · Người \d+: /.test(l)).length, 10);
  assert.match(text, /… và 2 nháp khác/);
  assert.ok(CloudReplyService.isOwnPost(text));
});

test("the cap: individual notices under 5 per 10 minutes and 20 per hour; above it all waiting drafts go in one digest, at most one per 10 minutes", () => {
  const two = [draft({ id: 1 }), draft({ id: 2 })];
  assert.deepEqual(CloudNoticeService.plan([], { postsInTenMinutes: 0, postsInHour: 0, lastDigestAt: null }, NOW), { kind: "wait" });
  assert.equal(CloudNoticeService.plan(two, { postsInTenMinutes: 3, postsInHour: 3, lastDigestAt: null }, NOW).kind, "notices");
  // 4 already: two more would make 6 > 5 → one digest for both, not one notice and a digest
  assert.deepEqual(CloudNoticeService.plan(two, { postsInTenMinutes: 4, postsInHour: 4, lastDigestAt: null }, NOW), { kind: "digest", drafts: two });
  assert.equal(CloudNoticeService.plan(two, { postsInTenMinutes: 0, postsInHour: 19, lastDigestAt: null }, NOW).kind, "digest");
  // a digest went out 9 minutes ago: wait; 10 minutes: the next one
  assert.equal(CloudNoticeService.plan(two, { postsInTenMinutes: 5, postsInHour: 9, lastDigestAt: NOW - 9 * 60_000 }, NOW).kind, "wait");
  assert.equal(CloudNoticeService.plan(two, { postsInTenMinutes: 5, postsInHour: 9, lastDigestAt: NOW - 10 * 60_000 }, NOW).kind, "digest");
});

test("answers start with the draft's code and say what happened, including how a closed draft ended", () => {
  const d = draft();
  assert.equal(CloudNoticeService.answer.sent(d), "Nháp K7M: đã gửi tới \"Gia đình\".");
  assert.equal(CloudNoticeService.answer.hint(d), "Nháp K7M: chỉ hiểu \"ok\" (gửi) hoặc \"huỷ\" (bỏ), nên chưa làm gì. Muốn sửa thì sửa trên trang Nháp.");
  assert.equal(CloudNoticeService.answer.closed(draft({ status: "sent", decidedVia: "owner_ui", decidedAt: NOW }), "Asia/Ho_Chi_Minh"),
    "Nháp K7M: đã gửi trên trang cấu hình lúc 10:42.");
  assert.equal(CloudNoticeService.answer.closed(draft({ status: "discarded", discardReason: "owner_replied", decidedAt: null })),
    "Nháp K7M: đã hủy vì anh đã tự trả lời trong hội thoại.");
  assert.equal(CloudNoticeService.closedHow(draft({ status: "discarded", discardReason: "agent" })), "discarded_agent");
  assert.equal(CloudNoticeService.answer.closed(draft({ status: "discarded", discardReason: "blocked", decidedAt: null })), "Nháp K7M: đã đóng vì hội thoại bị chặn.");
  assert.equal(CloudNoticeService.closedHow(draft({ status: "expired" })), "expired");
  const a = CloudNoticeService.answer;
  for (const line of [a.sent(d), a.refused(d, "x"), a.dryRun(d), a.failed(d, "x"), a.discarded(d), a.sending(d), a.hint(d), a.late(d), a.closed(d), a.quoteHint(), a.digestHint()]) {
    assert.ok(CloudReplyService.isOwnPost(line), line);
  }
});

test("a chat whose name was never stored is not named by its Zalo id in any post (review round 5, N4)", () => {
  const unnamed = draft({ threadType: "user", zaloThreadId: "9001000000000000888", targetLabel: "9001000000000000888" });
  const posts = [
    CloudNoticeService.notice(unnamed, null),
    CloudNoticeService.digest([unnamed, draft({ shortCode: "P2Q" })]),
    CloudNoticeService.answer.sent(unnamed),
    CloudNoticeService.answer.refused(unnamed, "đang tắt gửi"),
    CloudNoticeService.answer.dryRun(unnamed),
    CloudNoticeService.answer.failed(unnamed, "mất mạng"),
  ];
  for (const p of posts) assert.doesNotMatch(p, /9001000000000000888/);
  assert.match(posts[0] ?? "", /^Nháp K7M · Chat chưa rõ tên\n/);
  assert.match(CloudNoticeService.notice(draft({ zaloThreadId: "4001", targetLabel: "4001" }), null), /^Nháp K7M · Nhóm chưa rõ tên\n/);
});
