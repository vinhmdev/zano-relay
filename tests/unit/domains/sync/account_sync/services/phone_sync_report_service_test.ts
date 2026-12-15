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

  test("isSystematicRefusal: everything refused (3 or more) or a large share (5 or more, 10 %) stops the pull; one odd message does not", () => {
    const is = PhoneSyncReportService.isSystematicRefusal;
    assert.equal(is(3, 1), false, "one odd message in a 3-message pull stays done");
    assert.equal(is(2, 2), false, "too few messages to call it systematic");
    assert.equal(is(3, 3), true, "every message refused");
    assert.equal(is(10_000, 4), false, "a handful in thousands");
    assert.equal(is(10_000, 1_000), true, "10 % of a large pull");
    assert.equal(is(10_000, 999), false);
    assert.equal(is(40, 5), true);
  });

  test("describeRefusals names counts and the most frequent reasons, never content", () => {
    const text = PhoneSyncReportService.describeRefusals(40, 12, new Map([["CHECK constraint failed: a", 2], ["x", 9], ["y", 1]]));
    assert.equal(text, "quá nhiều tin không lưu được (12/40 tin): x ×9; CHECK constraint failed: a ×2; y ×1");
  });
});
