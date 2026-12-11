import { randomUUID } from "node:crypto";
import os from "node:os";
import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { ProcessLivenessAdapter } from "../../../../core/process/process_liveness_adapter.ts";
import type { ListenerHolder, ListenerHolderKind, ListenerLease, ListenerLeaseResult } from "../models/listener_lease_model.ts";

type Row = Record<string, unknown>;

/** A holder refreshes its lease this often … */
export const LEASE_HEARTBEAT_MS = 15_000;
/** … and a lease without a heartbeat for this long can be taken over (crash, sleep, kill -9). @internal exported for tests */
export const LEASE_STALE_MS = 60_000;

const toLease = (r: Row): ListenerLease => ({
  accountId: Number(r.account_id),
  holderId: String(r.holder_id),
  holderKind: String(r.holder_kind) as ListenerHolderKind,
  pid: Number(r.pid),
  hostname: String(r.hostname),
  acquiredAt: Number(r.acquired_at),
  heartbeatAt: Number(r.heartbeat_at),
});

/**
 * Owns `listener_leases`: the lock every process takes before it opens the account's Zalo
 * websocket (`listen`, `daemon`, `sync --phone-sync`). Zalo keeps one web listener per account
 * and closes the other with code 3000, so two holders would kick each other in a loop.
 *
 * acquire() runs inside BEGIN IMMEDIATE (the SQLite write lock), so two processes racing for a
 * free lease cannot both win. A lease is free when there is no row, when its heartbeat is older
 * than LEASE_STALE_MS, or when its process is gone (same host).
 */
export class ListenerLeaseRepository {
  private readonly db: Db;
  private readonly now: () => number;
  private readonly isAlive: (pid: number) => boolean;
  private readonly host: string;

  constructor(db: Db, deps: { now?: () => number; isAlive?: (pid: number) => boolean; hostname?: string } = {}) {
    this.db = db;
    this.now = deps.now ?? Date.now;
    this.isAlive = deps.isAlive ?? ProcessLivenessAdapter.isPidAlive;
    this.host = deps.hostname ?? os.hostname();
  }

  /** A holder identity for this process. */
  newHolder(kind: ListenerHolderKind, pid: number = process.pid): ListenerHolder {
    return { holderId: randomUUID(), holderKind: kind, pid, hostname: this.host };
  }

  private isLive(lease: ListenerLease): boolean {
    if (this.now() - lease.heartbeatAt >= LEASE_STALE_MS) return false;
    return lease.hostname !== this.host || this.isAlive(lease.pid);
  }

  private read(accountId: number): ListenerLease | null {
    const r = this.db.prepare("SELECT * FROM listener_leases WHERE account_id = ?").get(accountId) as Row | undefined;
    return r ? toLease(r) : null;
  }

  /** The live owner, or null when the lease is free (a dead or stale row counts as free). */
  currentLease(accountId: number): ListenerLease | null {
    const lease = this.read(accountId);
    return lease && this.isLive(lease) ? lease : null;
  }

  /** Every live lease in this database (read-only; a dead or stale row is skipped, not deleted). */
  liveLeases(): ListenerLease[] {
    const rows = this.db.prepare("SELECT * FROM listener_leases ORDER BY account_id").all() as Row[];
    return rows.map(toLease).filter((l) => this.isLive(l));
  }

  acquire(accountId: number, holder: ListenerHolder): ListenerLeaseResult {
    return DatabaseAdapter.transaction(this.db, () => {
      const existing = this.read(accountId);
      if (existing && existing.holderId !== holder.holderId && this.isLive(existing)) return { acquired: false, owner: existing };
      const t = this.now();
      this.db.prepare(`
        INSERT INTO listener_leases (account_id, holder_id, holder_kind, pid, hostname, acquired_at, heartbeat_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (account_id) DO UPDATE SET holder_id = excluded.holder_id, holder_kind = excluded.holder_kind, pid = excluded.pid,
          hostname = excluded.hostname, acquired_at = excluded.acquired_at, heartbeat_at = excluded.heartbeat_at`)
        .run(accountId, holder.holderId, holder.holderKind, holder.pid, holder.hostname, t, t);
      const lease = this.read(accountId) as ListenerLease;
      const tookOverFrom = existing && existing.holderId !== holder.holderId ? existing : null;
      return { acquired: true, lease, tookOverFrom };
    });
  }

  /** Refresh our lease. false = it is no longer ours (taken over after we went stale): stop listening. */
  heartbeat(accountId: number, holderId: string): boolean {
    const r = this.db.prepare("UPDATE listener_leases SET heartbeat_at = ? WHERE account_id = ? AND holder_id = ?").run(this.now(), accountId, holderId);
    return Number(r.changes) === 1;
  }

  /** Give the lease back (only if still ours). */
  release(accountId: number, holderId: string): void {
    this.db.prepare("DELETE FROM listener_leases WHERE account_id = ? AND holder_id = ?").run(accountId, holderId);
  }
}
