import type { Paths } from "../../../../shared/config/data_path_config.ts";
import { SessionFileRepository } from "../adapters/session_file_repository.ts";
import { DaemonStillRunningError, type DaemonStopResult } from "../models/daemon_stop_result_model.ts";
import { LoginLockUseCase } from "./login_lock_usecase.ts";

/** The listener was asked to stop and the logout was refused: it may be off now. */
const RESTART_ADVICE = " Nghe tin nền vẫn có thể tự dừng sau đó; nếu không đăng xuất nữa, mở trang cấu hình, vào Tổng quan rồi bấm Bật lại để nó chạy lại.";

/**
 * Đăng xuất on this machine (ADR-0008): under the instance's login lock (LoginInProgressError while a QR login runs),
 * first `stopDaemon` (bootstrap removes the daemon's launchd job, so nothing keeps listening with the session; null
 * when there is no launchd to ask), then delete the saved session (session.json; no copy is made). A daemon that
 * still runs after that, or may, keeps the session: DaemonStillRunningError, nothing deleted (review finding 1). The database
 * (messages, contacts) is kept.
 */
async function execute(
  paths: Pick<Paths, "dataDir" | "sessionFile">,
  stopDaemon: () => Promise<DaemonStopResult | null>,
): Promise<{ hadSession: boolean; daemon: DaemonStopResult | null }> {
  LoginLockUseCase.acquire(paths.dataDir);
  try {
    const daemon = await stopDaemon();
    if (daemon?.isStillRunning) throw new DaemonStillRunningError(`${daemon.message} Chưa đăng xuất: phiên đã lưu vẫn giữ nguyên.${daemon.isStopRequested ? RESTART_ADVICE : ""}`);
    return { hadSession: SessionFileRepository.removeSession(paths.sessionFile), daemon };
  } finally {
    LoginLockUseCase.release(paths.dataDir);
  }
}

export const LogoutUseCase = { execute } as const;
