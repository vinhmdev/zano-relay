import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import type { SyncScope } from "../../../../shared/config/app_config.ts";
import type { ZaloClient } from "../../../../shared/zalo/zalo_client_model.ts";
import type { AccountSyncOptions, AccountSyncSummary } from "../models/account_sync_summary_model.ts";
import type { PhoneSyncProgress } from "../models/phone_sync_progress_model.ts";
import { PhoneSyncReportService } from "../services/phone_sync_report_service.ts";
import { RunAccountSyncUseCase } from "./run_account_sync_usecase.ts";

/** What one sync covers: config scopes, one group's history, or phone sync only. */
export type SyncTarget =
  | { kind: "scopes"; scopes: readonly SyncScope[] }
  | { kind: "group"; zaloGroupId: string }
  | { kind: "phone"; since: number };

export interface SyncNowDeps {
  db: Db;
  client: ZaloClient;
  log: Logger;
  /** the account's shared pacer, so syncs and sends in every process keep one pace */
  pacer: { wait(): Promise<void> };
  delayMs: number;
  maxPagesPerGroup: number;
  /** true in the process that owns the started listener (phone sync goes over it) */
  ownsListener: boolean;
  /**
   * A phone sync in a process that does not own the listener takes the listener lease for its own temporary listener,
   * exactly as `sync --phone-sync` does (refused when a live process holds it). Only the config UI sets this, after
   * finding no daemon on the lease (ADR-0007 §5).
   */
  mayTakeListener?: boolean;
  /** stop at the next Zalo call (the config UI's Ctrl+C) */
  signal?: AbortSignal;
  /** the run's `sync_runs` id, as soon as it exists */
  onRunStarted?: (runId: number) => void;
  /** a phone sync's progress, at every change (ADR-0009) */
  onPhoneProgress?: (progress: PhoneSyncProgress) => void;
}

function optionsFor(target: SyncTarget, d: SyncNowDeps): Partial<AccountSyncOptions> {
  const base = { delayMs: d.delayMs, maxPagesPerGroup: d.maxPagesPerGroup, phoneSince: null };
  switch (target.kind) {
    case "scopes":
      return { ...base, contacts: target.scopes.includes("contacts"), groups: target.scopes.includes("groups"), groupHistory: target.scopes.includes("group_history") };
    case "group":
      return { ...base, contacts: false, groups: true, groupHistory: true, groupIds: [target.zaloGroupId] };
    case "phone":
      // without the listener here, the phone sync opens its own (RunAccountSyncUseCase takes the lease first)
      return { ...base, contacts: false, groups: false, groupHistory: false, phoneSince: target.since, viaOwnListener: d.ownsListener };
  }
}

/**
 * One sync over plain HTTP (getAllFriends, getGroupInfo, getCloudMessage), paced by the shared
 * pacer; never opens a websocket. Phone sync is the exception and only runs where the listener
 * is owned (the daemon). Two syncs of one account never overlap (AccountSyncBusyError).
 */
export class SyncNowUseCase {
  private readonly d: SyncNowDeps;

  constructor(deps: SyncNowDeps) {
    this.d = deps;
  }

  /** Human-readable skipped-message note for MCP callers (keeps interface/ decoupled from services/). */
  static describePhoneSkipped(s: AccountSyncSummary): string {
    return PhoneSyncReportService.describeSkipped(s);
  }

  execute(target: SyncTarget): Promise<AccountSyncSummary> {
    if (target.kind === "phone" && !this.d.ownsListener && !this.d.mayTakeListener) {
      return Promise.reject(new Error("sync_from_phone chỉ chạy trong tiến trình giữ listener (daemon)"));
    }
    return new RunAccountSyncUseCase(this.d.db, this.d.client, this.d.log, optionsFor(target, this.d), {
      limiter: this.d.pacer,
      ...(this.d.signal ? { signal: this.d.signal } : {}),
      ...(this.d.onRunStarted ? { onRunStarted: this.d.onRunStarted } : {}),
      ...(this.d.onPhoneProgress ? { onPhoneProgress: this.d.onPhoneProgress } : {}),
    }).run();
  }
}
