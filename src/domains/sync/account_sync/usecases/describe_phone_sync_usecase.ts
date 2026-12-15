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

/** What to do after a stopped pull: run it again, or (refusals a re-run meets again) fix the cause first. */
function rerun(summary: Pick<AccountSyncSummary, "phoneTooManyNotStored" | "phonePartsFailed">): string {
  return PhoneSyncReportService.describeRerun(summary.phoneTooManyNotStored, summary.phonePartsFailed > 0);
}

/** The words of a phone pull's end for the delivery layers (CLI, MCP) of this feature, which may not reach into services/. */
export const DescribePhoneSyncUseCase = { end, skipped, rerun } as const;
