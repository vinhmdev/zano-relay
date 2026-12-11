import type { Db } from "../../../../core/database/database_adapter.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import { MessageRepository } from "../../../messaging/messages/index.ts";
import { ListenerLeaseRepository } from "../../listener_leases/index.ts";
import { RUN_STALE_MS, SyncRunRepository } from "../../sync_runs/index.ts";
import type { ArchiveCoverage } from "../models/archive_coverage_model.ts";

/** What the archive holds and how fresh it is; reads the database only (stale rows are reported, never marked). */
function execute(db: Db, now: number): ArchiveCoverage {
  const leases = new ListenerLeaseRepository(db);
  return {
    messages: new MessageRepository(db).coverage(null),
    accounts: ListAccountsUseCase.execute(db).map((account) => ({ account, listenerLease: leases.currentLease(account.id) })),
    latestRuns: new SyncRunRepository(db).listLatestRunsByKind()
      .map((r) => ({ ...r, isStale: r.status === "running" && (r.heartbeatAt === null || now - r.heartbeatAt >= RUN_STALE_MS) })),
  };
}

export const GetArchiveCoverageUseCase = { execute } as const;
