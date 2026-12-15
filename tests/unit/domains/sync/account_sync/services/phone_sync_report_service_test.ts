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
      PhoneSyncReportService.describeStop({ phoneConversations: 12, phoneConversationsReceived: 623 }, "lỗi"),
      "lỗi (đã lưu 12/623 hội thoại điện thoại đã gửi)",
    );
    assert.equal(
      PhoneSyncReportService.describeStop({ phoneConversations: 0, phoneConversationsReceived: 0 }, "điện thoại tắt"),
      "điện thoại tắt",
    );
  });

  test("toResult maps AccountSyncSummary fields to snake_case contract shape", () => {
    const r = PhoneSyncReportService.toResult(summary({ phoneMessagesSkipped: 3, phonePartsFailed: 2, phoneStoppedBecause: "ngắt" }));
    assert.deepEqual(r, {
      phone_conversations: 12,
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
    const legacy = PhoneSyncReportService.describeCounts({ phone_conversations: 9, messages_new: 45, messages_updated: 0 });
    assert.equal(legacy, "hội thoại 9, tin mới 45, tin cập nhật 0");
  });
});
