import type { Db } from "../../../../core/database/database_adapter.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import { PhoneSyncRequestRepository } from "../adapters/phone_sync_request_repository.ts";
import type { PhoneSyncRequest } from "../models/phone_sync_request_model.ts";

const OWN_BUSY = /^Một lượt đồng bộ khác đang chạy \(pid (\d+)\)/;

/**
 * A request stored before round 2 of QA df55bfe #3 failed with "Một lượt đồng bộ khác đang chạy (pid P)" where P was
 * the page that asked for it (its own "Đồng bộ ngay" was running): shown with what really happened. The row is kept.
 */
function withOwnBusyReason(r: PhoneSyncRequest): PhoneSyncRequest {
  const m = r.status === "error" && r.reason !== null ? OWN_BUSY.exec(r.reason) : null;
  if (!m || r.pid === null || Number(m[1]) !== r.pid) return r;
  return { ...r, reason: "Trang này đang đồng bộ nên chưa kéo được từ điện thoại; thử lại khi đồng bộ xong." };
}

/** One request as it stands now (an overdue queued one, or one whose process died, is closed as 'error' first). */
function execute(db: Db, id: number, deps: { now?: () => number; isAlive?: (pid: number) => boolean } = {}): PhoneSyncRequest | null {
  const repo = new PhoneSyncRequestRepository(db, deps);
  repo.expireStale();
  const r = repo.get(id);
  return r ? withOwnBusyReason(r) : null;
}

/** The account's open (queued or running) request, so a reloaded page picks it up again (ADR-0009); null when none. */
function open(db: Db, deps: { now?: () => number; isAlive?: (pid: number) => boolean } = {}): PhoneSyncRequest | null {
  const account = ListAccountsUseCase.execute(db)[0];
  return account ? new PhoneSyncRequestRepository(db, deps).openRequest(account.id) : null;
}

/** The open request and the recent failed ones (with their reason), for the sync screen (ADR-0009, QA df55bfe #4). */
function list(db: Db, deps: { now?: () => number; isAlive?: (pid: number) => boolean } = {}): { open: PhoneSyncRequest | null; recentFailed: PhoneSyncRequest[] } {
  const account = ListAccountsUseCase.execute(db)[0];
  if (!account) return { open: null, recentFailed: [] };
  const repo = new PhoneSyncRequestRepository(db, deps);
  return { open: repo.openRequest(account.id), recentFailed: repo.recentFailed(account.id).map(withOwnBusyReason) };
}

export const GetPhoneSyncRequestUseCase = { execute, open, list } as const;
