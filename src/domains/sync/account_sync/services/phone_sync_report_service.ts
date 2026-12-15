import type { AccountSyncSummary } from "../models/account_sync_summary_model.ts";

const count = (n: number): string => n.toLocaleString("vi-VN");

/**
 * When so many messages could not be stored that it is not odd data (a fault of the schema or of our own code, or a feed
 * the phone sent broken), the pull ends as an error. It is judged ONCE, on the final totals, after everything that arrived
 * is stored (a cluster of odd messages early in a large feed must not end the save, and a re-run would stop at the same
 * place). `seen` is every message of the conversations looked at, `skipped` those not stored: no usable time, or refused by
 * the database. One rule, both kinds counted together:
 *  - nothing stored at all: every message skipped, and at least 3 of them; or
 *  - a large share not stored: at least 5 of them and at least 10 % of `seen`.
 * One odd message in a 3-message pull (1 of 3), or a handful in thousands, stays done.
 */
const NOT_STORED_ALL_MIN = 3;
const NOT_STORED_SHARE_MIN = 5;
const NOT_STORED_SHARE = 0.1;

function isTooManyNotStored(seen: number, skipped: number): boolean {
  if (skipped >= NOT_STORED_ALL_MIN && skipped === seen) return true;
  return skipped >= NOT_STORED_SHARE_MIN && skipped >= seen * NOT_STORED_SHARE;
}

/**
 * Why the pull ended for it: how many of how many, that the rest is stored (a re-run gives the same result, so it is not
 * advised), then the two causes apart: messages with no usable time, and messages the database refused with its reasons
 * (SQLite's text or the node code, never content), the most frequent first.
 */
function describeNotStored(seen: number, skipped: number, unusableTime: number, refusedReasons: ReadonlyMap<string, number>): string {
  const refused = [...refusedReasons.values()].reduce((sum, n) => sum + n, 0);
  const top = [...refusedReasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([reason, n]) => `${reason} ×${count(n)}`).join("; ");
  const causes = [
    ...(unusableTime > 0 ? [`${count(unusableTime)} tin không có thời gian dùng được`] : []),
    ...(refused > 0 ? [`${count(refused)} tin bị cơ sở dữ liệu từ chối (${top})`] : []),
  ].join("; ");
  const rest = skipped < seen ? "; các tin còn lại đã lưu" : "";
  return `quá nhiều tin không lưu được (${count(skipped)}/${count(seen)} tin${rest}): ${causes}`;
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
    phone_stopped_because: s.phoneStoppedBecause, phone_too_many_not_stored: s.phoneTooManyNotStored,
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

/** The advice after a stopped pull: a re-run fills in what is missing, except for messages not stored, which it would meet again. */
function describeRerun(isNotStored: boolean, hasFailedParts: boolean): string {
  if (!isNotStored) return "Chạy lại để bổ sung phần còn thiếu (tin đã lưu không bị lưu trùng).";
  return hasFailedParts
    ? "Chạy lại chỉ bổ sung được các phần lịch sử điện thoại không gửi được; tin không lưu được vẫn sẽ không lưu được cho tới khi sửa nguyên nhân (xem lý do)."
    : "Tin không lưu được sẽ vẫn không lưu được khi chạy lại: cần sửa nguyên nhân trước (xem lý do).";
}

/**
 * True when the pull's save ran to the end and its only problem is that too many messages could not be stored: not a pull that
 * "stopped midway" (nothing is left to fill in). A failed history part, or a stop, is a different story and keeps its own words.
 * Takes the result record (page, daemon, MCP) or the summary's two fields.
 */
function isSavedButNotStored(result: Record<string, unknown> | null): boolean {
  return result?.phone_too_many_not_stored === true && num(result, "phone_parts_failed") === 0;
}

const NOT_STORED_PHRASE = "quá nhiều tin không lưu được";

/** "đã lưu xong nhưng quá nhiều tin không lưu được (5/20 tin; …): …": the reason of such a pull, led by what did happen. */
function describeSavedButNotStored(reason: string): string {
  const why = withoutFinalStop(reason);
  return `đã lưu xong nhưng ${why.startsWith(NOT_STORED_PHRASE) ? why : `${NOT_STORED_PHRASE}: ${why}`}`;
}

/** A reason that already ends in a full stop ("Điện thoại đã từ chối yêu cầu.") does not get a second one. */
const withoutFinalStop = (text: string): string => text.replace(/[.\s]+$/, "");

/**
 * True when a pull that ended in error got somewhere: the phone sent conversations, something was stored, a history part
 * failed or too many messages were not stored. One that did not (nobody picked the request up, the phone declined) did not
 * stop "midway" and has nothing "missing" to fill in: it is said with its reason alone.
 */
function hasProgress(result: Record<string, unknown> | null): boolean {
  return num(result, "phone_conversations_received") > 0 || num(result, "phone_conversations") > 0
    || num(result, "phone_conversations_without_messages") > 0 || num(result, "phone_parts_failed") > 0
    || result?.phone_too_many_not_stored === true;
}

/** What the CLI prints when a phone pull ends: done with its counts, or stopped early with why and how far it got. */
function describeEnd(result: Record<string, unknown> | null, stoppedBecause: string | null, via = ""): string {
  if (stoppedBecause === null) return `Đồng bộ từ điện thoại xong${via}: ${describeCounts(result)}.`;
  if (!hasProgress(result)) return `Đồng bộ từ điện thoại KHÔNG XONG${via}: ${withoutFinalStop(stoppedBecause)}. Chưa nhận hay lưu được hội thoại nào; chạy lại khi đã sửa nguyên nhân.`;
  if (isSavedButNotStored(result)) {
    return `Đồng bộ từ điện thoại${via} ${describeSavedButNotStored(stoppedBecause)}. Đã lưu: ${describeCounts(result)}. ${describeRerun(true, false)}`;
  }
  return `Đồng bộ từ điện thoại DỪNG GIỮA CHỪNG${via}: ${stoppedBecause}. Đã lưu: ${describeCounts(result)}. ${describeRerun(result?.phone_too_many_not_stored === true, num(result, "phone_parts_failed") > 0)}`;
}

/** Words for the end of a phone pull, shared by the CLI, the daemon's outcome, the config page's request and MCP. */
export const PhoneSyncReportService = {
  isTooManyNotStored, describeNotStored, isSavedButNotStored, describeSavedButNotStored, hasProgress, withoutFinalStop, describeRerun, describeSkipped, describeStop, toResult, describeCounts, describeEnd,
} as const;
