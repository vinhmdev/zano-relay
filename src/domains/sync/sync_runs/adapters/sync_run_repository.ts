import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { ProcessLivenessAdapter } from "../../../../core/process/process_liveness_adapter.ts";
import type { SyncRun, SyncRunCommand, SyncRunStatus } from "../models/sync_run_model.ts";
import type { LatestSyncRun } from "../models/latest_sync_run_model.ts";

type Row = Record<string, unknown>;

/** A running listen / sync run that has not sent a heartbeat for this long is treated as dead (also how get_archive_coverage reads a running row). */
export const RUN_STALE_MS = 5 * 60_000;
export const RUN_HEARTBEAT_MS = 60_000;
/** Why a run whose process is gone (or silent for RUN_STALE_MS) was closed by another process. */
const RUN_DEAD_REASON = "tiến trình chạy lượt này đã dừng giữa chừng (bị tắt, hoặc không còn báo hiệu)";

/** Owns `sync_runs`: one row per sync / listen run (audit, `stats`, and the one-listener guard). */
export class SyncRunRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  /** `phoneSinceMs`: start of a phone sync's range (0 = all history), kept so the run can be shown with it (ADR-0009) */
  startRun(accountId: number, command: SyncRunCommand, pid: number = process.pid, phoneSync = false, phoneSinceMs: number | null = null): number {
    const t = this.now();
    const r = this.db.prepare("INSERT INTO sync_runs (account_id, command, status, started_at, pid, heartbeat_at, phone_sync, phone_since_ms) VALUES (?, ?, 'running', ?, ?, ?, ?, ?) RETURNING id")
      .get(accountId, command, t, pid, t, phoneSync ? 1 : 0, phoneSync ? phoneSinceMs : null) as Row;
    return Number(r.id);
  }

  /**
   * Start a `sync` run unless another live one exists for the account; the check and the insert
   * share one IMMEDIATE transaction, so two processes can never both start. `phoneSince`: the range start of a phone
   * sync (0 = all history), null for any other sync.
   */
  startExclusiveSyncRun(accountId: number, phoneSince: number | null, isAlive: (pid: number) => boolean = ProcessLivenessAdapter.isPidAlive, staleMs = RUN_STALE_MS): { runId: number } | { busy: SyncRun } {
    return DatabaseAdapter.transaction(this.db, () => {
      const live = this.activeRun(accountId, "command = 'sync'", isAlive, staleMs);
      if (live) return { busy: live };
      return { runId: this.startRun(accountId, "sync", process.pid, phoneSince !== null, phoneSince) };
    });
  }

  /** Sign of life for a running run (listen, and sync while it runs). */
  heartbeat(runId: number): void {
    this.db.prepare("UPDATE sync_runs SET heartbeat_at = ? WHERE id = ? AND status = 'running'").run(this.now(), runId);
  }

  /** A 'running' row whose process is gone or whose heartbeat is older than `staleMs` is closed as 'error' (one wording everywhere). */
  private closeIfDead(r: Row, t: number, isAlive: (pid: number) => boolean, staleMs: number): SyncRun | null {
    const pid = r.pid === null ? null : Number(r.pid);
    const heartbeatAt = r.heartbeat_at === null ? null : Number(r.heartbeat_at);
    const fresh = heartbeatAt !== null && t - heartbeatAt < staleMs;
    if (pid !== null && fresh && isAlive(pid)) return { id: Number(r.id), pid, heartbeatAt, phoneSync: Number(r.phone_sync) === 1 };
    this.db.prepare("UPDATE sync_runs SET status = 'error', finished_at = ?, error = ? WHERE id = ? AND status = 'running'").run(t, RUN_DEAD_REASON, Number(r.id));
    return null;
  }

  /**
   * The live run matching `filter`, if any. A 'running' row whose process is gone or whose
   * heartbeat is older than `staleMs` (crash, kill -9, power loss) is marked 'error' and ignored.
   */
  private activeRun(accountId: number, filter: string, isAlive: (pid: number) => boolean, staleMs: number): SyncRun | null {
    const rows = this.db.prepare(`SELECT id, pid, heartbeat_at, phone_sync FROM sync_runs WHERE account_id = ? AND status = 'running' AND ${filter} ORDER BY id DESC`)
      .all(accountId) as Row[];
    const t = this.now();
    let live: SyncRun | null = null;
    for (const r of rows) {
      const run = this.closeIfDead(r, t, isAlive, staleMs);
      if (run) live ??= run;
    }
    return live;
  }

  /**
   * Close every 'running' run of any account whose process is gone: a run whose process was stopped from outside
   * (Đăng xuất removes the background listener mid-pull, a crash) never finishes its own row, and the page must not
   * keep listing it as running. Unlike `activeRun`, a live process with an old heartbeat is left running: after the Mac
   * sleeps, a page read can come before the daemon's first heartbeat, and its live row must not be closed (heartbeat
   * only renews a running row). Returns how many were closed.
   */
  closeDeadRuns(isAlive: (pid: number) => boolean = ProcessLivenessAdapter.isPidAlive): number {
    const rows = this.db.prepare("SELECT id, pid, heartbeat_at, phone_sync FROM sync_runs WHERE status = 'running'").all() as Row[];
    const t = this.now();
    // the heartbeat is not judged here: only the process (Infinity = never stale)
    return rows.filter((r) => this.closeIfDead(r, t, isAlive, Number.POSITIVE_INFINITY) === null).length;
  }

  /**
   * Every live `sync` / `listen` run of any account, newest first. Read-only (a dead or stale row is skipped, not
   * marked), so it works on a database opened read-only (delete-data).
   */
  liveRuns(isAlive: (pid: number) => boolean = ProcessLivenessAdapter.isPidAlive, staleMs = RUN_STALE_MS): Array<SyncRun & { command: SyncRunCommand }> {
    const rows = this.db.prepare("SELECT id, command, pid, heartbeat_at, phone_sync FROM sync_runs WHERE status = 'running' ORDER BY id DESC").all() as Row[];
    const t = this.now();
    return rows
      .map((r) => ({ id: Number(r.id), command: String(r.command) as SyncRunCommand, pid: r.pid === null ? null : Number(r.pid), heartbeatAt: r.heartbeat_at === null ? null : Number(r.heartbeat_at), phoneSync: Number(r.phone_sync) === 1 }))
      .filter((r) => r.pid !== null && r.heartbeatAt !== null && t - r.heartbeatAt < staleMs && isAlive(r.pid));
  }

  /** A live `sync` run for this account, phone sync or not (a second sync must not start; QA df55bfe #3). */
  activeSyncRun(accountId: number, isAlive: (pid: number) => boolean = ProcessLivenessAdapter.isPidAlive, staleMs = RUN_STALE_MS): SyncRun | null {
    return this.activeRun(accountId, "command = 'sync'", isAlive, staleMs);
  }

  /** A live `listen` run for this account (blocks `sync --phone-sync`). */
  activeListenRun(accountId: number, isAlive: (pid: number) => boolean = ProcessLivenessAdapter.isPidAlive, staleMs = RUN_STALE_MS): SyncRun | null {
    return this.activeRun(accountId, "command = 'listen'", isAlive, staleMs);
  }

  /** A live `sync --phone-sync` run for this account (blocks `listen`). */
  activePhoneSyncRun(accountId: number, isAlive: (pid: number) => boolean = ProcessLivenessAdapter.isPidAlive, staleMs = RUN_STALE_MS): SyncRun | null {
    return this.activeRun(accountId, "command = 'sync' AND phone_sync = 1", isAlive, staleMs);
  }

  finishRun(runId: number, status: SyncRunStatus, summary: unknown, error: string | null = null): void {
    this.db.prepare("UPDATE sync_runs SET status = ?, finished_at = ?, summary_json = ?, error = ? WHERE id = ?")
      .run(status, this.now(), JSON.stringify(summary), error, runId);
  }

  /** One run by id (any command), or null. */
  getRun(runId: number): Row | null {
    return (this.db.prepare("SELECT id, command, status, started_at, finished_at, summary_json, error, phone_sync, phone_since_ms FROM sync_runs WHERE id = ?").get(runId) as Row | undefined) ?? null;
  }

  /** When the newest finished `sync` run that ended `done` finished, or null. */
  lastSyncFinishedAt(): number | null {
    const r = this.db.prepare("SELECT MAX(finished_at) AS t FROM sync_runs WHERE command = 'sync' AND status = 'done'").get() as Row;
    return r.t === null || r.t === undefined ? null : Number(r.t);
  }

  /** The newest run of each kind (account sync, phone sync, listen) with when that kind last ended `done`. Read-only: a stale row is reported, not marked. */
  listLatestRunsByKind(): LatestSyncRun[] {
    const rows = this.db.prepare(`
      SELECT r.id, r.command, r.phone_sync, r.status, r.started_at, r.finished_at, r.heartbeat_at, r.error,
             (SELECT MAX(d.finished_at) FROM sync_runs d WHERE d.command = r.command AND d.phone_sync = r.phone_sync AND d.status = 'done') AS last_done_at
      FROM sync_runs r WHERE r.id IN (SELECT MAX(id) FROM sync_runs GROUP BY command, phone_sync)
      ORDER BY r.id`).all() as Row[];
    const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
    return rows.map((r) => ({
      kind: r.command === "listen" ? "listen" : Number(r.phone_sync) === 1 ? "phone_sync" : "sync",
      id: Number(r.id), status: String(r.status) as LatestSyncRun["status"], startedAt: Number(r.started_at),
      finishedAt: num(r.finished_at), heartbeatAt: num(r.heartbeat_at), error: typeof r.error === "string" ? r.error : null, lastDoneAt: num(r.last_done_at),
    }));
  }

  listRecentRuns(limit = 5): Row[] {
    return this.db.prepare("SELECT id, command, status, started_at, finished_at, summary_json, error, phone_sync, phone_since_ms FROM sync_runs ORDER BY started_at DESC, id DESC LIMIT ?").all(limit);
  }
}
