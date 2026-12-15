import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { PhoneSyncReportService } from "../../../../../../src/domains/sync/account_sync/services/phone_sync_report_service.ts";
import type { AccountSyncSummary } from "../../../../../../src/domains/sync/account_sync/models/account_sync_summary_model.ts";
import { emptyIngestCounters } from "../../../../../../src/domains/sync/ingest/models/ingest_counters_model.ts";

function summary(over: Partial<AccountSyncSummary> = {}): AccountSyncSummary {
  return {
    accountId: 1,
    friends: 0,
    groups: 0,
    members: 0,
    groupHistoryPages: 0,
    phoneConversations: 12,
    phoneConversationsWithoutMessages: 0,
    phoneUnresolved: 1,
    phoneConversationsReceived: 623,
    phoneMessagesSkipped: 0,
    phonePartsFailed: 0,
    phoneStoppedBecause: null,
    phoneTooManyNotStored: false,
    apiCalls: 5,
    ingest: { ...emptyIngestCounters(), messagesInserted: 100, messagesUpdated: 2 },
    errors: [],
    ...over,
  };
}

describe("PhoneSyncReportService", () => {
  test("describeStop formats X/Y when phone sent conversations and bare message otherwise", () => {
    assert.equal(
      PhoneSyncReportService.describeStop({ phoneConversations: 12, phoneConversationsWithoutMessages: 0, phoneConversationsReceived: 623 }, "lỗi"),
      "lỗi (đã lưu tin của 12/623 hội thoại điện thoại đã gửi)",
    );
    // conversations that arrived with nothing storable are said apart, never counted as stored (QA-F1)
    assert.equal(
      PhoneSyncReportService.describeStop({ phoneConversations: 480, phoneConversationsWithoutMessages: 160, phoneConversationsReceived: 640 }, "lỗi"),
      "lỗi (đã lưu tin của 480/640 hội thoại điện thoại đã gửi, 160 hội thoại không có tin nào lưu được)",
    );
    assert.equal(
      PhoneSyncReportService.describeStop({ phoneConversations: 0, phoneConversationsWithoutMessages: 0, phoneConversationsReceived: 0 }, "điện thoại tắt"),
      "điện thoại tắt",
    );
  });

  test("toResult maps AccountSyncSummary fields to snake_case contract shape", () => {
    const r = PhoneSyncReportService.toResult(summary({ phoneMessagesSkipped: 3, phonePartsFailed: 2, phoneStoppedBecause: "ngắt" }));
    assert.deepEqual(r, {
      phone_conversations: 12,
      phone_conversations_without_messages: 0,
      phone_conversations_received: 623,
      phone_unresolved: 1,
      phone_messages_skipped: 3,
      phone_parts_failed: 2,
      phone_stopped_because: "ngắt",
      phone_too_many_not_stored: false,
      messages_new: 100,
      messages_updated: 2,
      api_calls: 5,
      errors: [],
    });
  });

  test("describeEnd renders done, done with skipped/failed parts, stopped early, and v0.1.1 shapes", () => {
    const done = PhoneSyncReportService.describeEnd(PhoneSyncReportService.toResult(summary()), null, " (tiến trình nền)");
    assert.match(done, /^Đồng bộ từ điện thoại xong \(tiến trình nền\): hội thoại 12\/623 \(không xác định id: 1\), tin mới 100, tin cập nhật 2\.$/);

    const withIssues = PhoneSyncReportService.describeEnd(
      PhoneSyncReportService.toResult(summary({ phoneMessagesSkipped: 3, phonePartsFailed: 2 })),
      null,
    );
    assert.match(withIssues, /bỏ qua 3 tin không lưu được/);
    assert.match(withIssues, /điện thoại không gửi được 2 phần lịch sử/);

    const stoppedWithParts = PhoneSyncReportService.describeEnd(
      PhoneSyncReportService.toResult(summary({ phonePartsFailed: 2, phoneStoppedBecause: "điện thoại không gửi được 2 phần lịch sử (mã 500) (đã lưu 12/623 hội thoại điện thoại đã gửi)" })),
      "điện thoại không gửi được 2 phần lịch sử (mã 500) (đã lưu 12/623 hội thoại điện thoại đã gửi)",
    );
    assert.match(stoppedWithParts, /^Đồng bộ từ điện thoại DỪNG GIỮA CHỪNG: điện thoại không gửi được 2 phần lịch sử/);
    assert.match(stoppedWithParts, /điện thoại không gửi được 2 phần lịch sử/);

    const stopped = PhoneSyncReportService.describeEnd(
      PhoneSyncReportService.toResult(summary({ phoneStoppedBecause: "mất kết nối" })),
      "mất kết nối",
    );
    assert.match(stopped, /^Đồng bộ từ điện thoại DỪNG GIỮA CHỪNG: mất kết nối\. Đã lưu: hội thoại 12\/623/);
    assert.match(stopped, /Chạy lại để bổ sung phần còn thiếu/);

    // v0.1.1 legacy result lacks phone_conversations_received / skipped / parts_failed
    // a conversation that has nothing storable is named in the counts, apart from the stored ones
    const empty = PhoneSyncReportService.describeCounts(PhoneSyncReportService.toResult(summary({ phoneConversations: 480, phoneConversationsReceived: 640, phoneConversationsWithoutMessages: 160 })));
    assert.match(empty, /^hội thoại 480\/640 \(không xác định id: 1\), 160 hội thoại không có tin nào lưu được, tin mới 100/);

    const legacy = PhoneSyncReportService.describeCounts({ phone_conversations: 9, messages_new: 45, messages_updated: 0 });
    assert.equal(legacy, "hội thoại 9, tin mới 45, tin cập nhật 0");
  });

  test("isTooManyNotStored, on final totals, one rule for both kinds: nothing stored (3 or more skipped, all of them) or 5 or more not stored and at least 10 % of those seen", () => {
    const is = PhoneSyncReportService.isTooManyNotStored; // (seen, skipped: no usable time or refused by the database)
    assert.equal(is(3, 1), false, "one odd message in a 3-message pull stays done");
    assert.equal(is(2, 2), false, "too few messages to call it systematic");
    assert.equal(is(3, 3), true, "nothing stored at all");
    assert.equal(is(10_000, 4), false, "a handful in thousands");
    assert.equal(is(10_000, 1_000), true, "10 % of a large pull not stored");
    assert.equal(is(10_000, 999), false);
    assert.equal(is(40, 5), true);
    assert.equal(is(1_760, 480), true, "a quarter without a usable time is a pull missing a quarter of its messages (QA's feed)");
    assert.equal(is(258_000, 3), false, "three odd messages in a quarter of a million");
  });

  test("describeRerun: a re-run is advised for what is missing, never for refused messages", () => {
    assert.match(PhoneSyncReportService.describeRerun(false, true), /^Chạy lại để bổ sung/);
    assert.match(PhoneSyncReportService.describeRerun(true, false), /vẫn không lưu được khi chạy lại/);
    assert.doesNotMatch(PhoneSyncReportService.describeRerun(true, false), /Chạy lại để bổ sung/);
    assert.match(PhoneSyncReportService.describeRerun(true, true), /chỉ bổ sung được các phần lịch sử điện thoại không gửi được/);
    const stopped = PhoneSyncReportService.describeEnd({ phone_conversations: 5, phone_too_many_not_stored: true }, "quá nhiều tin không lưu được (9/10 tin; các tin còn lại đã lưu): 9 tin không có thời gian dùng được");
    assert.doesNotMatch(stopped, /Chạy lại để bổ sung/);
  });

  test("describeNotStored gives counts, then the two causes apart (no usable time; refused by the database with the most frequent reasons), never content", () => {
    const text = PhoneSyncReportService.describeNotStored(40, 12, 3, new Map([["CHECK constraint failed: a", 2], ["x", 6], ["y", 1]]));
    assert.equal(text, "quá nhiều tin không lưu được (12/40 tin; các tin còn lại đã lưu): 3 tin không có thời gian dùng được; 9 tin bị cơ sở dữ liệu từ chối (x ×6; CHECK constraint failed: a ×2; y ×1)");
    assert.equal(PhoneSyncReportService.describeNotStored(4, 4, 4, new Map()), "quá nhiều tin không lưu được (4/4 tin): 4 tin không có thời gian dùng được", "nothing was stored: it does not say the rest is");
  });

  test("a pull that ended in error before it got anywhere is said with its reason alone, not as stopped midway or as something to fill in (N1)", () => {
    const nothing = PhoneSyncReportService.toResult(summary({ phoneConversations: 0, phoneConversationsReceived: 0, phoneUnresolved: 0, phoneStoppedBecause: "Điện thoại đã từ chối yêu cầu." }));
    assert.equal(PhoneSyncReportService.hasProgress(nothing), false);
    const said = PhoneSyncReportService.describeEnd(nothing, "Điện thoại đã từ chối yêu cầu.", " (tiến trình nền)");
    assert.equal(said, "Đồng bộ từ điện thoại KHÔNG XONG (tiến trình nền): Điện thoại đã từ chối yêu cầu. Chưa nhận hay lưu được hội thoại nào; chạy lại khi đã sửa nguyên nhân.");
    assert.doesNotMatch(said, /DỪNG GIỮA CHỪNG|bổ sung phần còn thiếu/);
    // a pull that got somewhere keeps its sentence
    assert.equal(PhoneSyncReportService.hasProgress(PhoneSyncReportService.toResult(summary())), true);
    assert.equal(PhoneSyncReportService.hasProgress(PhoneSyncReportService.toResult(summary({ phoneConversations: 0, phoneConversationsReceived: 0, phonePartsFailed: 1 }))), true);
    assert.equal(PhoneSyncReportService.hasProgress(PhoneSyncReportService.toResult(summary({ phoneConversations: 0, phoneConversationsReceived: 0, phoneTooManyNotStored: true }))), true);
  });

  test("a pull whose save ran to the end and only had too many messages not stored is not called stopped midway; a failed part or a stop keeps its words (QA 49cf253 F2)", () => {
    const reason = "quá nhiều tin không lưu được (9/39 tin; các tin còn lại đã lưu): 9 tin không có thời gian dùng được (đã lưu tin của 4/5 hội thoại điện thoại đã gửi)";
    const only = PhoneSyncReportService.toResult(summary({ phoneTooManyNotStored: true, phoneMessagesSkipped: 9, phoneStoppedBecause: reason }));
    assert.equal(PhoneSyncReportService.isSavedButNotStored(only), true);
    const text = PhoneSyncReportService.describeEnd(only, reason);
    assert.match(text, /^Đồng bộ từ điện thoại đã lưu xong nhưng quá nhiều tin không lưu được \(9\/39 tin/);
    assert.match(text, /Đã lưu: hội thoại 12\/623/);
    assert.match(text, /Tin không lưu được sẽ vẫn không lưu được khi chạy lại/);
    assert.doesNotMatch(text, /DỪNG GIỮA CHỪNG|dừng giữa chừng|bổ sung phần còn thiếu/);
    assert.match(PhoneSyncReportService.describeEnd(only, reason, " (tiến trình nền)"), /^Đồng bộ từ điện thoại \(tiến trình nền\) đã lưu xong nhưng /);
    // a reason that does not open with the phrase still gets it once
    assert.equal(PhoneSyncReportService.describeSavedButNotStored("lạ."), "đã lưu xong nhưng quá nhiều tin không lưu được: lạ");

    const withFailedPart = PhoneSyncReportService.toResult(summary({ phoneTooManyNotStored: true, phoneMessagesSkipped: 9, phonePartsFailed: 1, phoneStoppedBecause: reason }));
    assert.equal(PhoneSyncReportService.isSavedButNotStored(withFailedPart), false);
    assert.match(PhoneSyncReportService.describeEnd(withFailedPart, reason), /^Đồng bộ từ điện thoại DỪNG GIỮA CHỪNG: /);
    const stopped = PhoneSyncReportService.toResult(summary({ phoneStoppedBecause: "lỗi kết nối" }));
    assert.equal(PhoneSyncReportService.isSavedButNotStored(stopped), false);
    assert.match(PhoneSyncReportService.describeEnd(stopped, "lỗi kết nối"), /^Đồng bộ từ điện thoại DỪNG GIỮA CHỪNG: /);
    assert.equal(PhoneSyncReportService.isSavedButNotStored(null), false);
  });
});
