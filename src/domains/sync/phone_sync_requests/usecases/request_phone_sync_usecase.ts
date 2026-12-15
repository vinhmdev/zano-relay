import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import { SecretRedactionService } from "../../../../core/logging/secret_redaction_service.ts";
import { TimeService } from "../../../../core/time/time_service.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import { AccountSyncBusyError, PhoneSyncReportService, type PhoneSyncProgress } from "../../account_sync/index.ts";
import { ListenerLeaseRepository } from "../../listener_leases/index.ts";
import { SyncRunRepository } from "../../sync_runs/index.ts";
import { PhoneSyncRequestRepository } from "../adapters/phone_sync_request_repository.ts";
import { PhoneSyncNoAccountError, PhoneSyncRequestBusyError, type PhoneSyncEnd, type PhoneSyncRequest } from "../models/phone_sync_request_model.ts";

/** Runs one phone sync in this process after taking the free listener lease; resolves with how it ended. */
export type PhoneSyncRunHere = (sinceMs: number, onProgress: (progress: PhoneSyncProgress) => void, onRunStarted: (runId: number) => void) => Promise<PhoneSyncEnd>;

export interface RequestPhoneSyncDeps {
  runHere: PhoneSyncRunHere;
  now?: () => number;
  isAlive?: (pid: number) => boolean;
  /** this process (the `web` page): a request or lease it holds itself is named as "this page", never "another process" */
  pid?: number;
}

/**
 * The config UI asks for a phone sync (ADR-0007 §5). The process that holds the account's single web listener must
 * run it: when the daemon holds the lease the request is queued for it; when nobody does, this process runs it now
 * (its phone sync takes the lease for the duration, like `sync --phone-sync`); when `listen` or another phone sync
 * holds it, it is refused. Returns the stored request and, when it runs here, the work to wait for.
 */
export class RequestPhoneSyncUseCase {
  private readonly db: Db;
  private readonly log: Logger;
  private readonly deps: RequestPhoneSyncDeps;
  private readonly requests: PhoneSyncRequestRepository;

  constructor(db: Db, log: Logger, deps: RequestPhoneSyncDeps) {
    this.db = db;
    this.log = log;
    this.deps = deps;
    this.requests = new PhoneSyncRequestRepository(db, { ...(deps.now ? { now: deps.now } : {}), ...(deps.isAlive ? { isAlive: deps.isAlive } : {}) });
  }

  execute(sinceMs: number): { request: PhoneSyncRequest; work: Promise<void> | null } {
    const account = ListAccountsUseCase.execute(this.db)[0];
    if (!account) throw new PhoneSyncNoAccountError("Instance này chưa đăng nhập (chưa có tài khoản): đăng nhập trước rồi mới đồng bộ từ điện thoại.");
    const ownPid = this.deps.pid ?? process.pid;
    const open = this.requests.openRequest(account.id);
    if (open) {
      const range = TimeService.describeRange(open.sinceMs, open.requestedAt);
      throw new PhoneSyncRequestBusyError(open.runBy === "ui" && open.pid === ownPid
        ? `Trang này đang kéo lịch sử từ điện thoại (khoảng ${range}), chờ xong.`
        : open.runBy === "daemon"
          ? `Tiến trình nền đang kéo lịch sử từ điện thoại (yêu cầu #${open.id}, khoảng ${range}), chờ xong.`
          : `Một trang cấu hình khác đang kéo lịch sử từ điện thoại (yêu cầu #${open.id}, pid ${open.pid ?? "?"}, khoảng ${range}), chờ xong.`);
    }
    const lease = new ListenerLeaseRepository(this.db, { ...(this.deps.now ? { now: this.deps.now } : {}), ...(this.deps.isAlive ? { isAlive: this.deps.isAlive } : {}) })
      .currentLease(account.id);
    // the daemon puts a request back in its queue while its own sync runs, so it is queued whatever runs now
    if (lease?.holderKind === "daemon") return { request: this.requests.create(account.id, sinceMs, "daemon"), work: null };
    // two syncs of one account never overlap: refuse now (409, nothing stored) instead of storing a request that can
    // only fail; this page's own "Đồng bộ ngay" is named as such, never as another process (QA df55bfe #3, round 2)
    const syncing = new SyncRunRepository(this.db, this.deps.now).activeSyncRun(account.id, this.deps.isAlive);
    if (syncing) {
      throw new PhoneSyncRequestBusyError(syncing.pid === ownPid
        ? `Trang này đang đồng bộ (lần #${syncing.id}), chờ xong rồi kéo từ điện thoại.`
        : `Một lượt đồng bộ khác đang chạy (pid ${syncing.pid ?? "?"}); không chạy chồng. Thử lại sau.`);
    }
    if (lease && lease.pid === ownPid) {
      throw new PhoneSyncRequestBusyError("Trang này đang giữ listener Zalo để kéo lịch sử từ điện thoại, chờ xong.");
    }
    if (lease) {
      throw new PhoneSyncRequestBusyError(`Listener Zalo đang do tiến trình khác giữ (${lease.holderKind}, pid ${lease.pid}); `
        + "chỉ tiến trình đó mới đồng bộ từ điện thoại được. Dừng nó, hoặc chạy daemon rồi thử lại.");
    }
    const request = this.requests.create(account.id, sinceMs, "ui");
    const work = this.deps.runHere(sinceMs, (progress) => this.requests.setProgress(request.id, progress), (runId) => this.requests.setRunId(request.id, runId)).then(
      (end) => {
        if (end.stoppedBecause === null) {
          this.requests.finish(request.id, "done", end.result, null);
          return;
        }
        const reason = SecretRedactionService.redactText(end.stoppedBecause);
        this.log.warn(PhoneSyncReportService.isSavedButNotStored(end.result)
          ? `Đồng bộ từ điện thoại (giao diện cấu hình) ${PhoneSyncReportService.describeSavedButNotStored(reason)}`
          : `Đồng bộ từ điện thoại (giao diện cấu hình) dừng giữa chừng: ${reason}`);
        this.requests.finish(request.id, "error", end.result, reason);
      },
      (err: unknown) => {
        // a sync of this page started in the instant between the check above and this run
        const ownBusy = err instanceof AccountSyncBusyError && err.busy !== null && err.busy.pid === ownPid ? err.busy : null;
        const reason = ownBusy
          ? `Trang này đang đồng bộ (lần #${ownBusy.id}), chờ xong rồi kéo từ điện thoại.`
          : SecretRedactionService.redactText((err as Error).message);
        this.log.warn(`Đồng bộ từ điện thoại (giao diện cấu hình) lỗi: ${reason}`);
        this.requests.finish(request.id, "error", null, reason);
      },
    );
    return { request, work };
  }
}
