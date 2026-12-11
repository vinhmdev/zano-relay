import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import type { SyncScope } from "../../../../shared/config/app_config.ts";
import { AccountSyncBusyError } from "../models/account_sync_summary_model.ts";
import type { SyncNowUseCase } from "./sync_now_usecase.ts";

type Timer = ReturnType<typeof setTimeout>;

export interface PeriodicSyncOptions {
  intervalMs: number;
  scopes: readonly SyncScope[];
  /** first run after the daemon starts (lets the listener connect and catch up first) */
  firstRunDelayMs: number;
  /** first retry delay after a failed run; doubles per failure, capped at intervalMs */
  backoffBaseMs: number;
  /** wait this long when another process's sync is still running */
  busyRetryMs: number;
}

export const DEFAULT_PERIODIC_SYNC: Omit<PeriodicSyncOptions, "intervalMs" | "scopes"> = {
  firstRunDelayMs: 60_000, backoffBaseMs: 5 * 60_000, busyRetryMs: 10 * 60_000,
};

export type PeriodicSyncOutcome = "done" | "busy" | "error";

/**
 * The daemon's reconciliation loop: one sync of the configured scopes every `intervalMs`,
 * resuming from the sync_state checkpoints. The next run is scheduled only after the current
 * one ends, so runs never overlap in this process; AccountSyncBusyError keeps them from
 * overlapping with other processes. Failures back off exponentially.
 */
export class PeriodicSyncUseCase {
  private readonly sync: Pick<SyncNowUseCase, "execute">;
  private readonly log: Logger;
  private readonly opts: PeriodicSyncOptions;
  private readonly schedule: (fn: () => void, ms: number) => Timer;
  private timer: Timer | null = null;
  private stopped = false;
  private failures = 0;
  private current: Promise<PeriodicSyncOutcome> | null = null;

  constructor(sync: Pick<SyncNowUseCase, "execute">, log: Logger, opts: PeriodicSyncOptions, schedule: (fn: () => void, ms: number) => Timer = (fn, ms) => setTimeout(fn, ms)) {
    this.sync = sync;
    this.log = log;
    this.opts = opts;
    this.schedule = schedule;
  }

  start(): void {
    this.plan(this.opts.firstRunDelayMs);
  }

  /** Stop scheduling; a run in progress finishes on its own. Resolves when it has. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.current;
  }

  private plan(ms: number): void {
    if (this.stopped) return;
    this.timer = this.schedule(() => {
      this.timer = null;
      void this.runOnce();
    }, ms);
    this.timer.unref?.();
  }

  /** One reconciliation now (used by the timer; exposed for tests). */
  runOnce(): Promise<PeriodicSyncOutcome> {
    if (this.current) return this.current;
    this.current = this.sync.execute({ kind: "scopes", scopes: this.opts.scopes }).then((s) => {
      this.failures = 0;
      this.log.info(`Đồng bộ định kỳ xong: bạn bè ${s.friends}, nhóm ${s.groups}, trang lịch sử ${s.groupHistoryPages}, tin mới ${s.ingest.messagesInserted}`);
      this.plan(this.opts.intervalMs);
      return "done" as const;
    }, (err: unknown) => {
      if (err instanceof AccountSyncBusyError) {
        this.log.info(`Đồng bộ định kỳ hoãn: ${err.message}`);
        this.plan(Math.min(this.opts.intervalMs, this.opts.busyRetryMs));
        return "busy" as const;
      }
      this.failures++;
      const delay = Math.min(this.opts.intervalMs, this.opts.backoffBaseMs * 2 ** (this.failures - 1));
      this.log.warn(`Đồng bộ định kỳ lỗi (lần ${this.failures}), thử lại sau ${Math.round(delay / 60_000)} phút: ${(err as Error).message}`);
      this.plan(delay);
      return "error" as const;
    }).finally(() => {
      this.current = null;
    });
    return this.current;
  }
}
