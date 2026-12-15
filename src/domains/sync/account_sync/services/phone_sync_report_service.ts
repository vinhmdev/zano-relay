import type { AccountSyncSummary } from "../models/account_sync_summary_model.ts";

const count = (n: number): string => n.toLocaleString("vi-VN");

/** "bỏ qua 3 tin không lưu được": the one note of a pull that went through but could not store some messages. */
function describeSkipped(s: Pick<AccountSyncSummary, "phoneMessagesSkipped">): string {
  return `bỏ qua ${count(s.phoneMessagesSkipped)} tin không lưu được (tin không có thời gian dùng được, hoặc cơ sở dữ liệu từ chối)`;
}

/**
 * Why a phone pull stopped, for people: the cause, and how far the storing had got when the phone had already sent
 * its conversations ("đã lưu 12/623 hội thoại": what is stored stays, a new pull fills in the rest).
 */
function describeStop(s: Pick<AccountSyncSummary, "phoneConversations" | "phoneConversationsReceived">, message: string): string {
  return s.phoneConversationsReceived > 0
    ? `${message} (đã lưu ${count(s.phoneConversations)}/${count(s.phoneConversationsReceived)} hội thoại điện thoại đã gửi)`
    : message;
}

/**
 * The counts of a phone pull as the config page's request `result`, the daemon's outcome and MCP show them (snake_case,
 * contract PhoneSyncRequest.result). `phone_stopped_because` is null for a pull that went through to the end.
 */
function toResult(s: AccountSyncSummary): Record<string, unknown> {
  return {
    phone_conversations: s.phoneConversations, phone_conversations_received: s.phoneConversationsReceived,
    // conversations whose id Zalo could not resolve are counted apart, as the CLI does (QA df55bfe #6)
    phone_unresolved: s.phoneUnresolved, phone_messages_skipped: s.phoneMessagesSkipped, phone_parts_failed: s.phonePartsFailed,
    phone_stopped_because: s.phoneStoppedBecause,
    messages_new: s.ingest.messagesInserted, messages_updated: s.ingest.messagesUpdated, api_calls: s.apiCalls, errors: s.errors,
  };
}

const num = (result: Record<string, unknown> | null, key: string): number => Number(result?.[key] ?? 0);

/**
 * One line of what a pull stored, from a `toResult` record (also one a v0.1.1 daemon stored, which lacks the newer
 * keys): "hội thoại 12/623 (không xác định id: 1), tin mới 4, tin cập nhật 0, bỏ qua 3 tin …".
 */
function describeCounts(result: Record<string, unknown> | null): string {
  const stored = num(result, "phone_conversations");
  const received = num(result, "phone_conversations_received");
  const unresolved = num(result, "phone_unresolved");
  const skipped = num(result, "phone_messages_skipped");
  const failedParts = num(result, "phone_parts_failed");
  return [
    `hội thoại ${count(stored)}${received > 0 ? `/${count(received)}` : ""}${unresolved ? ` (không xác định id: ${count(unresolved)})` : ""}`,
    `tin mới ${count(num(result, "messages_new"))}`,
    `tin cập nhật ${count(num(result, "messages_updated"))}`,
    ...(skipped > 0 ? [describeSkipped({ phoneMessagesSkipped: skipped })] : []),
    ...(failedParts > 0 ? [`điện thoại không gửi được ${count(failedParts)} phần lịch sử`] : []),
  ].join(", ");
}

/** What the CLI prints when a phone pull ends: done with its counts, or stopped early with why and how far it got. */
function describeEnd(result: Record<string, unknown> | null, stoppedBecause: string | null, via = ""): string {
  if (stoppedBecause === null) return `Đồng bộ từ điện thoại xong${via}: ${describeCounts(result)}.`;
  return `Đồng bộ từ điện thoại DỪNG GIỮA CHỪNG${via}: ${stoppedBecause}. Đã lưu: ${describeCounts(result)}. `
    + "Chạy lại để bổ sung phần còn thiếu (tin đã lưu không bị lưu trùng).";
}

/** Words for the end of a phone pull, shared by the CLI, the daemon's outcome, the config page's request and MCP. */
export const PhoneSyncReportService = { describeSkipped, describeStop, toResult, describeCounts, describeEnd } as const;
