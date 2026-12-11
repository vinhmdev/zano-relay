import type { Account } from "../../../identity/account/index.ts";
import type { ConversationCoverage } from "../../../messaging/messages/index.ts";
import type { ListenerLease } from "../../listener_leases/index.ts";
import type { LatestSyncRun } from "../../sync_runs/index.ts";

/**
 * How complete and how fresh the whole archive is, so a summary can state its coverage honestly (MCP
 * `get_archive_coverage`): what is stored per source, who listens now, and the last run of each kind.
 */
export interface ArchiveCoverage {
  messages: ConversationCoverage;
  /** every account in the database with its live listener lease (null: nobody receives new messages now) */
  accounts: Array<{ account: Account; listenerLease: ListenerLease | null }>;
  /** the newest account sync, phone sync and listener run, when there has been one; `isStale`: still marked running but its heartbeat stopped */
  latestRuns: Array<LatestSyncRun & { isStale: boolean }>;
}
