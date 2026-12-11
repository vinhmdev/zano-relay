import { setTimeout as delay } from "node:timers/promises";
import type { Db } from "../../../../core/database/database_adapter.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import { ListenerLeaseRepository } from "../../listener_leases/index.ts";
import { PhoneSyncRequestRepository } from "../adapters/phone_sync_request_repository.ts";
import type { PhoneSyncRequest } from "../models/phone_sync_request_model.ts";

const POLL_MS = 2_000;
const CLOSED = new Set(["done", "error", "cancelled"]);

export interface RunPhoneSyncByDaemonDeps {
  now?: () => number;
  isAlive?: (pid: number) => boolean;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
}

/**
 * CLI `sync --phone-sync` while the daemon holds the account's listener (ADR-0008: the background listener is always
 * on): the phone sync cannot open a second listener, so it is queued for the daemon exactly as the config UI does
 * (ADR-0007 §5) and this process waits for the result. `isDaemonListening` says whether that applies.
 */
export class RunPhoneSyncByDaemonUseCase {
  private readonly db: Db;
  private readonly deps: RunPhoneSyncByDaemonDeps;

  constructor(db: Db, deps: RunPhoneSyncByDaemonDeps = {}) {
    this.db = db;
    this.deps = deps;
  }

  private repoDeps(): { now?: () => number; isAlive?: (pid: number) => boolean } {
    return { ...(this.deps.now ? { now: this.deps.now } : {}), ...(this.deps.isAlive ? { isAlive: this.deps.isAlive } : {}) };
  }

  /** The account's listener is held by a live daemon. */
  isDaemonListening(): boolean {
    const account = ListAccountsUseCase.execute(this.db)[0];
    if (!account) return false;
    return new ListenerLeaseRepository(this.db, this.repoDeps()).currentLease(account.id)?.holderKind === "daemon";
  }

  /**
   * Queue the request for the daemon and wait until it is closed (done, error: also when the daemon does not pick it up
   * within 60 s) or `signal` aborts (the request then stays with the daemon). PhoneSyncRequestBusyError when another
   * phone sync request is open.
   */
  async execute(sinceMs: number, signal?: AbortSignal): Promise<PhoneSyncRequest> {
    const account = ListAccountsUseCase.execute(this.db)[0];
    if (!account) throw new Error("Instance này chưa đăng nhập (chưa có tài khoản).");
    const repo = new PhoneSyncRequestRepository(this.db, this.repoDeps());
    let request = repo.create(account.id, sinceMs, "daemon");
    const sleep = this.deps.sleep ?? ((ms: number) => delay(ms, undefined, signal ? { signal } : {}).catch(() => undefined));
    while (!CLOSED.has(request.status) && !signal?.aborted) {
      await sleep(this.deps.pollMs ?? POLL_MS);
      repo.expireStale();
      request = repo.get(request.id) ?? request;
    }
    return request;
  }
}
