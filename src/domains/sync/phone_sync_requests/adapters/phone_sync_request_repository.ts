import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { ProcessLivenessAdapter } from "../../../../core/process/process_liveness_adapter.ts";
import type { PhoneSyncProgress } from "../../account_sync/index.ts";
import { PhoneSyncRequestBusyError, type PhoneSyncRequest, type PhoneSyncRequestStatus, type PhoneSyncRunner } from "../models/phone_sync_request_model.ts";

type Row = Record<string, unknown>;

/** A queued request the daemon has not started within this long is marked 'error' (ADR-0007 §5). */
const QUEUED_TIMEOUT_MS = 60_000;

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** A stored JSON object column; null when empty or unreadable. */
function jsonObject(v: unknown): Record<string, unknown> | null {
  if (typeof v !== "string") return null;
  try {
    return JSON.parse(v) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * A listener of v0.1.1 closed a pull that stopped early (or with failed history partitions) as `done` (reason empty)
 * and kept the cause in `result.errors` as "phone_sync: <message>" or "phone sync partition <p>: code <c>".
 * The row is not rewritten (a v0.1.1 listener may still be running and writes more of them); every read shows it as
 * the error it was, with that message as its reason.
 */
const LEGACY_STOP_PREFIX = "phone_sync: ";
const LEGACY_PARTITION_PREFIX = "phone sync partition ";

function legacyStop(status: string, result: Record<string, unknown> | null): string | null {
  if (status !== "done" || !Array.isArray(result?.errors)) return null;
  const errors = (result.errors as unknown[]).filter((e): e is string => typeof e === "string");
  const rawStored = Number(result.phone_conversations ?? 0);
  const stored = Number.isFinite(rawStored) ? rawStored : 0;
  const hit = errors.find((e) => e.startsWith(LEGACY_STOP_PREFIX));
  if (hit !== undefined) {
    return `${hit.slice(LEGACY_STOP_PREFIX.length)} (dừng giữa chừng; đã lưu ${stored.toLocaleString("vi-VN")} hội thoại, bản cũ ghi nhầm là xong; chạy lại để bổ sung)`;
  }
  const partErrors = errors.filter((e) => e.startsWith(LEGACY_PARTITION_PREFIX));
  if (partErrors.length > 0) {
    return `điện thoại không gửi được ${partErrors.length.toLocaleString("vi-VN")} phần lịch sử (đã lưu ${stored.toLocaleString("vi-VN")} hội thoại, bản cũ ghi nhầm là xong; chạy lại để bổ sung)`;
  }
  return null;
}

function toRequest(r: Row): PhoneSyncRequest {
  const result = jsonObject(r.result_json);
  const stopped = legacyStop(String(r.status), result);
  return {
    id: Number(r.id), accountId: Number(r.account_id), sinceMs: Number(r.since_ms), status: (stopped === null ? String(r.status) : "error") as PhoneSyncRequestStatus,
    runBy: String(r.run_by) as PhoneSyncRunner, requestedAt: Number(r.requested_at), startedAt: num(r.started_at), finishedAt: num(r.finished_at),
    pid: num(r.pid), result, reason: stopped ?? (typeof r.reason === "string" ? r.reason : null),
    progress: jsonObject(r.progress_json) as PhoneSyncProgress | null, runId: num(r.run_id),
  };
}

/** Owns `phone_sync_requests`: the queue of phone syncs the config UI hands to the listener holder. */
export class PhoneSyncRequestRepository {
  private readonly db: Db;
  private readonly now: () => number;
  private readonly isAlive: (pid: number) => boolean;

  constructor(db: Db, deps: { now?: () => number; isAlive?: (pid: number) => boolean } = {}) {
    this.db = db;
    this.now = deps.now ?? Date.now;
    this.isAlive = deps.isAlive ?? ProcessLivenessAdapter.isPidAlive;
  }

  /**
   * Close what can no longer happen: a queued request older than QUEUED_TIMEOUT_MS (the daemon did not pick it up),
   * and a running one whose process is gone.
   */
  expireStale(): void {
    const t = this.now();
    this.db.prepare("UPDATE phone_sync_requests SET status = 'error', finished_at = ?, reason = ? WHERE status = 'queued' AND requested_at <= ?")
      .run(t, "tiến trình nền không nhận yêu cầu trong 60 giây", t - QUEUED_TIMEOUT_MS);
    const running = this.db.prepare("SELECT id, pid FROM phone_sync_requests WHERE status = 'running'").all() as Row[];
    for (const r of running) {
      if (r.pid === null || !this.isAlive(Number(r.pid))) {
        this.db.prepare("UPDATE phone_sync_requests SET status = 'error', finished_at = ?, reason = ? WHERE id = ? AND status = 'running'")
          .run(t, "tiến trình chạy yêu cầu đã dừng giữa chừng", Number(r.id));
      }
    }
  }

  /** Insert a request (queued for the daemon, or running here for the UI); PhoneSyncRequestBusyError while one is open. */
  create(accountId: number, sinceMs: number, runBy: PhoneSyncRunner, pid: number = process.pid): PhoneSyncRequest {
    return DatabaseAdapter.transaction(this.db, () => {
      this.expireStale();
      const open = this.db.prepare("SELECT id, status FROM phone_sync_requests WHERE account_id = ? AND status IN ('queued', 'running')").get(accountId) as Row | undefined;
      if (open) throw new PhoneSyncRequestBusyError(`Đang có một yêu cầu đồng bộ từ điện thoại (#${String(open.id)}, ${String(open.status)}); chờ nó xong.`);
      const t = this.now();
      const r = this.db.prepare(`INSERT INTO phone_sync_requests (account_id, since_ms, status, run_by, requested_at, started_at, pid)
        VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`)
        .get(accountId, sinceMs, runBy === "ui" ? "running" : "queued", runBy, t, runBy === "ui" ? t : null, runBy === "ui" ? pid : null) as Row;
      return toRequest(r);
    });
  }

  /** The account's queued or running request (at most one, partial unique index), after closing stale ones. */
  openRequest(accountId: number): PhoneSyncRequest | null {
    this.expireStale();
    const r = this.db.prepare("SELECT * FROM phone_sync_requests WHERE account_id = ? AND status IN ('queued', 'running')").get(accountId) as Row | undefined;
    return r ? toRequest(r) : null;
  }

  /**
   * The account's last requests that ended in 'error' or 'cancelled', newest first, so the page lists them with their
   * reason (QA df55bfe #4); a request refused at POST is never stored. A `done` one that a v0.1.1 listener closed after
   * the pull stopped early (see legacyStop) is listed too, as the error it was.
   */
  recentFailed(accountId: number, limit = 10): PhoneSyncRequest[] {
    this.expireStale();
    return (this.db.prepare(`SELECT * FROM phone_sync_requests
      WHERE account_id = ? AND (
        status IN ('error', 'cancelled')
        OR (
          status = 'done'
          AND CASE WHEN json_valid(result_json) THEN json_type(result_json, '$.errors') END = 'array'
          AND EXISTS (
            SELECT 1
            FROM json_each(
              CASE
                WHEN json_valid(result_json) THEN
                  CASE WHEN json_type(result_json, '$.errors') = 'array' THEN result_json ELSE '{"errors":[]}' END
                ELSE '{"errors":[]}'
              END,
              '$.errors'
            )
            WHERE typeof(value) = 'text' AND (value GLOB ? OR value GLOB ?)
          )
        )
      )
      ORDER BY requested_at DESC, id DESC LIMIT ?`).all(accountId, `${LEGACY_STOP_PREFIX}*`, `${LEGACY_PARTITION_PREFIX}*`, limit) as Row[]).map(toRequest);
  }

  /** The sync run a request started (the page then shows the two as one). */
  setRunId(id: number, runId: number): void {
    this.db.prepare("UPDATE phone_sync_requests SET run_id = ? WHERE id = ?").run(runId, id);
  }

  get(id: number): PhoneSyncRequest | null {
    const r = this.db.prepare("SELECT * FROM phone_sync_requests WHERE id = ?").get(id) as Row | undefined;
    return r ? toRequest(r) : null;
  }

  /** The daemon takes the oldest queued request (one transaction, so two pollers never both take it). */
  claimQueued(pid: number = process.pid): PhoneSyncRequest | null {
    return DatabaseAdapter.transaction(this.db, () => {
      this.expireStale();
      const r = this.db.prepare(`UPDATE phone_sync_requests SET status = 'running', started_at = ?, pid = ?
        WHERE id = (SELECT id FROM phone_sync_requests WHERE status = 'queued' AND run_by = 'daemon' ORDER BY requested_at, id LIMIT 1)
        RETURNING *`).get(this.now(), pid) as Row | undefined;
      return r ? toRequest(r) : null;
    });
  }

  /** Put a claimed request back in the queue (another sync of the account was running); it keeps its request time. */
  requeue(id: number): void {
    this.db.prepare("UPDATE phone_sync_requests SET status = 'queued', started_at = NULL, pid = NULL, progress_json = NULL, run_id = NULL WHERE id = ? AND status = 'running'").run(id);
  }

  /** Where a running request stands (ADR-0009); only while it is still open, so a late report never touches a closed one. */
  setProgress(id: number, progress: PhoneSyncProgress): void {
    this.db.prepare("UPDATE phone_sync_requests SET progress_json = ? WHERE id = ? AND status IN ('queued', 'running')").run(JSON.stringify(progress), id);
  }

  finish(id: number, status: Extract<PhoneSyncRequestStatus, "done" | "error" | "cancelled">, result: Record<string, unknown> | null, reason: string | null): void {
    this.db.prepare("UPDATE phone_sync_requests SET status = ?, finished_at = ?, result_json = ?, reason = ? WHERE id = ? AND status IN ('queued', 'running')")
      .run(status, this.now(), result === null ? null : JSON.stringify(result), reason, id);
  }
}
