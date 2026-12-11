import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import { CONVERSATIONS_OWNED_TABLES, type Conversation } from "../../../messaging/conversations/index.ts";
import { MessageRepository, type ConversationCoverage } from "../../../messaging/messages/index.ts";
import { ListenerLeaseRepository } from "../../listener_leases/index.ts";
import { SyncRunRepository } from "../../sync_runs/index.ts";
import { SyncStateRepository, type SyncState } from "../../sync_state/index.ts";
import type { AccountSyncStatus } from "../models/account_sync_status_model.ts";

/** Sync states (with their checkpoints), the listener lease holder and recent runs, for every account in the database. */
function execute(db: Db, runs = 5): { accounts: AccountSyncStatus[]; recentRuns: Array<Record<string, unknown>> } {
  const leases = new ListenerLeaseRepository(db);
  const state = new SyncStateRepository(db);
  return {
    accounts: ListAccountsUseCase.execute(db).map((account) => ({
      account,
      listenerLease: leases.currentLease(account.id),
      syncStates: state.list(account.id),
    })),
    recentRuns: new SyncRunRepository(db).listRecentRuns(runs),
  };
}

/**
 * One conversation: what is stored per source, and for a group its history sync state (when the
 * last sync touched it and whether older history is complete).
 */
function conversation(db: Db, c: Conversation): { coverage: ConversationCoverage; groupHistoryState: SyncState | null } {
  return {
    coverage: new MessageRepository(db).coverage(c.id),
    groupHistoryState: c.threadType === "group" ? new SyncStateRepository(db).get(c.accountId, `group_history:${c.zaloThreadId}`) : null,
  };
}

/** A `sync_runs` row as the config UI shows it (contract SyncRun). */
export interface SyncRunView {
  id: number;
  kind: string;
  status: string;
  startedAt: number;
  finishedAt: number | null;
  summary: Record<string, unknown> | null;
  reason: string | null;
  /** a sync that pulled history from the phone */
  phoneSync: boolean;
  /** start of the phone sync's range (0 = all history); null for other syncs and phone syncs recorded before migration 0009 */
  phoneSinceMs: number | null;
}

/** A stored JSON object column; null when empty or unreadable. */
function jsonObject(v: unknown): Record<string, unknown> | null {
  if (typeof v !== "string") return null;
  try {
    return JSON.parse(v) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function toView(r: Record<string, unknown>): SyncRunView {
  const summary = jsonObject(r.summary_json);
  return {
    id: Number(r.id), kind: String(r.command), status: String(r.status), startedAt: Number(r.started_at),
    finishedAt: r.finished_at === null || r.finished_at === undefined ? null : Number(r.finished_at), summary, reason: typeof r.error === "string" ? r.error : null,
    phoneSync: Number(r.phone_sync) === 1, phoneSinceMs: r.phone_since_ms === null || r.phone_since_ms === undefined ? null : Number(r.phone_since_ms),
  };
}

/** Liveness of a run's process (test seam; default: the real pid check). */
type IsAlive = (pid: number) => boolean;

/**
 * One run by id (null when there is none). Writes: every running run whose process is gone is closed first (Đăng xuất
 * stopped the background listener mid-run, a crash), so it reads as ended, never as running.
 */
function run(db: Db, runId: number, isAlive?: IsAlive): SyncRunView | null {
  const repo = new SyncRunRepository(db);
  repo.closeDeadRuns(isAlive);
  const r = repo.getRun(runId);
  return r ? toView(r) : null;
}

/**
 * The sync screen's numbers: recent runs, when a sync last finished well, and how much is stored. Writes: every running
 * run whose process is gone is closed first, so "Các lần đồng bộ gần đây" never keeps one as running after Đăng xuất.
 * The two counts read the owners' tables by their published names, as `stats` does (known-violations KV-06).
 */
function overview(db: Db, runs = 10, isAlive?: IsAlive): { recentRuns: SyncRunView[]; lastSyncFinishedAt: number | null; conversationCount: number; messageCount: number } {
  const repo = new SyncRunRepository(db);
  repo.closeDeadRuns(isAlive);
  const messageCount = new MessageRepository(db).countMessagesBySource().reduce((n, r) => n + Number(r.n), 0);
  return {
    recentRuns: repo.listRecentRuns(runs).map(toView),
    lastSyncFinishedAt: repo.lastSyncFinishedAt(),
    conversationCount: DatabaseAdapter.countRows(db, CONVERSATIONS_OWNED_TABLES[0]),
    messageCount,
  };
}

export const GetSyncStatusUseCase = { execute, conversation, run, overview } as const;
