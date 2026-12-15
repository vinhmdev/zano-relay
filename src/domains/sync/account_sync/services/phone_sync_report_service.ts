import type { AccountSyncSummary } from "../models/account_sync_summary_model.ts";

const count = (n: number): string => n.toLocaleString("vi-VN");

/** The reason counted for a message whose time the phone sent as a number that is not a safe integer (it has no place in the archive). */
const UNUSABLE_TIME_REASON = "thời gian không dùng được";

/**
 * When refused messages are not odd data but a fault of the schema or of our own code, the pull ends as an error. It is judged
 * ONCE, on the final totals, after everything that arrived is stored (a cluster of odd messages early in a large feed must
 * not end the save, and a re-run would stop at the same place). `seen` is every message of the conversations looked at,
 * `skipped` those not stored (an unusable time, or refused by the database), `refused` those the database refused:
 *  - nothing stored at all: every message skipped, and at least 3 of them; or
 *  - a large share refused by the database: at least 5 and at least 10 % of `seen`.
 * Messages without a usable time are the phone's own data, named in the counts but not a share of the second rule: a feed
 * where a quarter of the messages have no time and the rest are stored is done. One odd message in a 3-message pull (1 of
 * 3), or a handful in thousands, stays done.
 */
const SYSTEMATIC_ALL_MIN = 3;
const SYSTEMATIC_SHARE_MIN = 5;
const SYSTEMATIC_SHARE = 0.1;

function isSystematicRefusal(seen: number, skipped: number, refused: number): boolean {
  if (skipped >= SYSTEMATIC_ALL_MIN && skipped === seen) return true;
  return refused >= SYSTEMATIC_SHARE_MIN && refused >= seen * SYSTEMATIC_SHARE;
}

/**
 * Why the pull ended for it: how many of how many, that the rest is stored (a re-run is refused the same way, so it is not
 * advised), and the reasons (SQLite's text or the node code, never content), the most frequent first.
 */
function describeRefusals(seen: number, skipped: number, reasons: ReadonlyMap<string, number>): string {
  const top = [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([reason, n]) => `${reason} ×${count(n)}`).join("; ");
  const rest = skipped < seen ? "; các tin còn lại đã lưu" : "";
  return `quá nhiều tin không lưu được (${count(skipped)}/${count(seen)} tin${rest}): ${top}`;
}

/** "bỏ qua 3 tin không lưu được": the one note of a pull that went through but could not store some messages. */
function describeSkipped(s: Pick<AccountSyncSummary, "phoneMessagesSkipped">): string {
  return `bỏ qua ${count(s.phoneMessagesSkipped)} tin không lưu được (tin không có thời gian dùng được, hoặc cơ sở dữ liệu từ chối)`;
}

/**
 * Why a phone pull stopped, for people: the cause, and how far the storing had got when the phone had already sent
 * its conversations ("đã lưu 12/623 hội thoại": what is stored stays, a new pull fills in the rest).
 */
function describeStop(
  s: Pick<AccountSyncSummary, "phoneConversations" | "phoneConversationsReceived" | "phoneConversationsWithoutMessages">, message: string,
): string {
  if (s.phoneConversationsReceived === 0) return message;
  const empty = s.phoneConversationsWithoutMessages > 0 ? `, ${count(s.phoneConversationsWithoutMessages)} hội thoại không có tin nào lưu được` : "";
  return `${message} (đã lưu tin của ${count(s.phoneConversations)}/${count(s.phoneConversationsReceived)} hội thoại điện thoại đã gửi${empty})`;
}

/**
 * The counts of a phone pull as the config page's request `result`, the daemon's outcome and MCP show them (snake_case,
 * contract PhoneSyncRequest.result). `phone_stopped_because` is null for a pull that went through to the end.
 */
function toResult(s: AccountSyncSummary): Record<string, unknown> {
  return {
    phone_conversations: s.phoneConversations, phone_conversations_without_messages: s.phoneConversationsWithoutMessages,
    phone_conversations_received: s.phoneConversationsReceived,
    // conversations whose id Zalo could not resolve are counted apart, as the CLI does (QA df55bfe #6)
    phone_unresolved: s.phoneUnresolved, phone_messages_skipped: s.phoneMessagesSkipped, phone_parts_failed: s.phonePartsFailed,
    phone_stopped_because: s.phoneStoppedBecause, phone_refused_too_many: s.phoneRefusedTooMany,
    messages_new: s.ingest.messagesInserted, messages_updated: s.ingest.messagesUpdated, api_calls: s.apiCalls, errors: s.errors,
  };
}

const num = (result: Record<string, unknown> | null, key: string): number => Number(result?.[key] ?? 0);

/**
 * One line of what a pull stored, from a `toResult` record (also one a v0.1.1 daemon stored, which lacks the newer
 * keys): "hội thoại 12/623 (không xác định id: 1), 2 hội thoại không có tin nào lưu được, tin mới 4, tin cập nhật 0, bỏ qua 3 tin …".
 */
function describeCounts(result: Record<string, unknown> | null): string {
  const stored = num(result, "phone_conversations");
  const received = num(result, "phone_conversations_received");
  const unresolved = num(result, "phone_unresolved");
  const empty = num(result, "phone_conversations_without_messages");
  const skipped = num(result, "phone_messages_skipped");
  const failedParts = num(result, "phone_parts_failed");
  return [
    `hội thoại ${count(stored)}${received > 0 ? `/${count(received)}` : ""}${unresolved ? ` (không xác định id: ${count(unresolved)})` : ""}`,
    ...(empty > 0 ? [`${count(empty)} hội thoại không có tin nào lưu được`] : []),
    `tin mới ${count(num(result, "messages_new"))}`,
    `tin cập nhật ${count(num(result, "messages_updated"))}`,
    ...(skipped > 0 ? [describeSkipped({ phoneMessagesSkipped: skipped })] : []),
    ...(failedParts > 0 ? [`điện thoại không gửi được ${count(failedParts)} phần lịch sử`] : []),
  ].join(", ");
}

/** The advice after a stopped pull: a re-run fills in what is missing, except for refusals, which it would meet again. */
function describeRerun(isRefusal: boolean, hasFailedParts: boolean): string {
  if (!isRefusal) return "Chạy lại để bổ sung phần còn thiếu (tin đã lưu không bị lưu trùng).";
  return hasFailedParts
    ? "Chạy lại chỉ bổ sung được các phần lịch sử điện thoại không gửi được; tin bị từ chối vẫn sẽ bị từ chối cho tới khi sửa nguyên nhân (xem lý do)."
    : "Tin bị từ chối sẽ vẫn bị từ chối khi chạy lại: cần sửa nguyên nhân trước (xem lý do).";
}

/** What the CLI prints when a phone pull ends: done with its counts, or stopped early with why and how far it got. */
function describeEnd(result: Record<string, unknown> | null, stoppedBecause: string | null, via = ""): string {
  if (stoppedBecause === null) return `Đồng bộ từ điện thoại xong${via}: ${describeCounts(result)}.`;
  return `Đồng bộ từ điện thoại DỪNG GIỮA CHỪNG${via}: ${stoppedBecause}. Đã lưu: ${describeCounts(result)}. ${describeRerun(result?.phone_refused_too_many === true, num(result, "phone_parts_failed") > 0)}`;
}

/** Words for the end of a phone pull, shared by the CLI, the daemon's outcome, the config page's request and MCP. */
export const PhoneSyncReportService = {
  UNUSABLE_TIME_REASON, isSystematicRefusal, describeRefusals, describeRerun, describeSkipped, describeStop, toResult, describeCounts, describeEnd,
} as const;
