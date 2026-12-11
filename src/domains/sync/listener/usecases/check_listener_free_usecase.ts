import type { Db } from "../../../../core/database/database_adapter.ts";
import { ListenerLeaseRepository } from "../../listener_leases/index.ts";

/**
 * Read-only check run BEFORE logging in to Zalo (`listen`, `daemon`): is a live process already
 * holding a listener lease in this data dir? If so, return why, so the caller can stop (or wait)
 * without a login and without opening a second websocket that Zalo would close with code 3000.
 * A data dir holds one session, so any live lease here belongs to this account. The real lock is
 * still `ListenerLeaseRepository.acquire()` after login; this only avoids the needless login.
 */
function execute(db: Db, deps: ConstructorParameters<typeof ListenerLeaseRepository>[1] = {}): string | null {
  const live = new ListenerLeaseRepository(db, deps).liveLeases()[0];
  if (!live) return null;
  return `Listener Zalo đang do tiến trình khác giữ (${live.holderKind}, pid ${live.pid} trên ${live.hostname}); `
    + "mỗi tài khoản chỉ có một listener web. Không đăng nhập; dừng tiến trình đó hoặc chờ nó xong rồi chạy lại.";
}

export const CheckListenerFreeUseCase = { execute } as const;
