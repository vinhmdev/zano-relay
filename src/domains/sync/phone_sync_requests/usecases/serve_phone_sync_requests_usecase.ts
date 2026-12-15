import { setTimeout as delay } from "node:timers/promises";
import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import { SecretRedactionService } from "../../../../core/logging/secret_redaction_service.ts";
import type { PhoneSyncProgress } from "../../account_sync/index.ts";
import { PhoneSyncRequestRepository } from "../adapters/phone_sync_request_repository.ts";
import type { PhoneSyncOutcome } from "../models/phone_sync_request_model.ts";

/** How often the daemon looks for a queued request (one indexed query; the UI asks the owner to tap confirm meanwhile). */
const PHONE_SYNC_POLL_MS = 3_000;

/** Runs one phone sync over the daemon's own listener, reporting its progress at every change (ADR-0009). */
export type PhoneSyncRunOverListener = (sinceMs: number, onProgress: (progress: PhoneSyncProgress) => void, onRunStarted: (runId: number) => void) => Promise<PhoneSyncOutcome>;

/**
 * The daemon's side of ADR-0007 §5: while it holds the listener lease it polls `phone_sync_requests`, takes the oldest
 * queued request and runs it with its own listener, writing running → done / error (error also when the pull stopped before it was whole). When another sync of the account
 * is running (the periodic sync), the request goes back to the queue and is tried again on the next poll, until the
 * 60 s pick-up limit closes it.
 */
export class ServePhoneSyncRequestsUseCase {
  private readonly requests: PhoneSyncRequestRepository;
  private readonly run: PhoneSyncRunOverListener;
  private readonly log: Logger;
  private readonly pollMs: number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private stopper: AbortController | null = null;
  private loop: Promise<void> | null = null;

  constructor(db: Db, run: PhoneSyncRunOverListener, log: Logger, deps: { pollMs?: number; now?: () => number; sleep?: (ms: number, signal: AbortSignal) => Promise<void> } = {}) {
    this.requests = new PhoneSyncRequestRepository(db, deps.now ? { now: deps.now } : {});
    this.run = run;
    this.log = log;
    this.pollMs = deps.pollMs ?? PHONE_SYNC_POLL_MS;
    this.sleep = deps.sleep ?? ((ms, signal) => delay(ms, undefined, { signal }).catch(() => {}));
  }

  /** Take and run at most one queued request; true when one was taken. */
  async serveOnce(): Promise<boolean> {
    const request = this.requests.claimQueued();
    if (!request) return false;
    this.log.info(`Đồng bộ từ điện thoại theo yêu cầu #${request.id} từ giao diện cấu hình — hãy bấm xác nhận trên điện thoại.`);
    try {
      const outcome = await this.run(request.sinceMs, (progress) => this.requests.setProgress(request.id, progress), (runId) => this.requests.setRunId(request.id, runId));
      if (outcome.status === "busy") this.requests.requeue(request.id);
      // a pull that stopped early is closed as an error, with its reason and the counts of what was stored before it stopped
      else if (outcome.status === "error") this.requests.finish(request.id, "error", outcome.result, SecretRedactionService.redactText(outcome.stoppedBecause ?? "dừng giữa chừng"));
      else this.requests.finish(request.id, "done", outcome.result, null);
    } catch (err) {
      const reason = SecretRedactionService.redactText((err as Error).message);
      this.log.warn(`Yêu cầu đồng bộ từ điện thoại #${request.id} lỗi: ${reason}`);
      this.requests.finish(request.id, "error", null, reason);
    }
    return true;
  }

  start(): void {
    if (this.loop) return;
    const stopper = new AbortController();
    this.stopper = stopper;
    this.loop = (async () => {
      while (!stopper.signal.aborted) {
        try {
          await this.serveOnce();
        } catch (err) {
          this.log.warn(`Không đọc được hàng chờ đồng bộ từ điện thoại (sẽ thử lại): ${(err as Error).message}`);
        }
        await this.sleep(this.pollMs, stopper.signal);
      }
    })();
  }

  /** Stop polling; a phone sync already running finishes first (it is bounded by the phone's confirm timeout). */
  async stop(): Promise<void> {
    this.stopper?.abort();
    await this.loop;
    this.loop = null;
    this.stopper = null;
  }
}
