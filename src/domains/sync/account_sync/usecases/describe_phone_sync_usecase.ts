import type { AccountSyncSummary } from "../models/account_sync_summary_model.ts";
import { PhoneSyncReportService } from "../services/phone_sync_report_service.ts";

/** What the CLI prints when a phone pull of this process ends: done with its counts, or stopped early with why and how far it got. */
function end(summary: AccountSyncSummary): string {
  return PhoneSyncReportService.describeEnd(PhoneSyncReportService.toResult(summary), summary.phoneStoppedBecause);
}

/** The note of a phone pull that went through but skipped some messages (MCP `note`, the run's reason). */
function skipped(summary: Pick<AccountSyncSummary, "phoneMessagesSkipped">): string {
  return PhoneSyncReportService.describeSkipped(summary);
}

/**
 * The line that says why a phone pull did not finish, for MCP and the CLI's error: "stopped midway" and "run it again to fill
 * in the rest" only for a pull that got somewhere; one that never got anywhere (never picked up, declined by the phone) says its reason alone.
 * One whose save ran to the end and that only had too many messages not stored says exactly that (it did not stop midway).
 */
function stopped(summary: AccountSyncSummary, command: string): string {
  const reason = summary.phoneStoppedBecause ?? "";
  if (!PhoneSyncReportService.hasProgress(PhoneSyncReportService.toResult(summary))) {
    return `Kéo từ điện thoại không xong: ${PhoneSyncReportService.withoutFinalStop(reason)}. Chưa nhận hay lưu được hội thoại nào; chạy ${command} lại khi đã sửa nguyên nhân.`;
  }
  if (isSavedButNotStored(summary)) return `Kéo từ điện thoại ${PhoneSyncReportService.describeSavedButNotStored(reason)}. ${rerun(summary)}`;
  return `Kéo từ điện thoại dừng giữa chừng: ${PhoneSyncReportService.withoutFinalStop(reason)}. ${rerun(summary)}`;
}

/** The pull's save ran to the end and only too many messages could not be stored: it did not stop midway. */
function isSavedButNotStored(summary: Pick<AccountSyncSummary, "phoneTooManyNotStored" | "phonePartsFailed">): boolean {
  return summary.phoneTooManyNotStored && summary.phonePartsFailed === 0;
}

/** The parenthesis of the CLI's "Đồng bộ CHƯA xong (…)" line: what happened to a pull that did not finish. */
function unfinished(summary: Pick<AccountSyncSummary, "phoneTooManyNotStored" | "phonePartsFailed">): string {
  return isSavedButNotStored(summary) ? "kéo từ điện thoại đã lưu xong nhưng quá nhiều tin không lưu được" : "kéo từ điện thoại dừng giữa chừng";
}

/** What to do after a stopped pull: run it again, or (refusals a re-run meets again) fix the cause first. */
function rerun(summary: Pick<AccountSyncSummary, "phoneTooManyNotStored" | "phonePartsFailed">): string {
  return PhoneSyncReportService.describeRerun(summary.phoneTooManyNotStored, summary.phonePartsFailed > 0);
}

/** The words of a phone pull's end for the delivery layers (CLI, MCP) of this feature, which may not reach into services/. */
export const DescribePhoneSyncUseCase = { end, skipped, rerun, stopped, unfinished } as const;
