import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import type { Paths } from "../../../../shared/config/data_path_config.ts";
import { NPX_COMMAND } from "../../../../shared/config/product_name_config.ts";
import type { ZaloClient } from "../../../../shared/zalo/zalo_client_model.ts";
import { SessionCheckRepository } from "../adapters/session_check_repository.ts";
import { SessionFileRepository } from "../adapters/session_file_repository.ts";
import { LoginUnavailableError, RELOGIN_ADVICE, SessionExpiredError, type SessionFile } from "../models/session_file_model.ts";
import { LoginFailureService } from "../services/login_failure_service.ts";

/** The login call (zca-js through ZcaClientAdapter in production; a test seam otherwise). */
export type SessionLogin = (session: SessionFile, log: Logger, onHttpStatus: (status: number) => void) => Promise<ZaloClient>;

const zcaLogin: SessionLogin = async (session, log, onHttpStatus) => {
  // loaded lazily so commands that never talk to Zalo (and the tests) never load zca-js
  const { ZcaClientAdapter } = await import("../adapters/zca_client_adapter.ts");
  return ZcaClientAdapter.loginWithSession(session, log, onHttpStatus);
};

/**
 * Log in with the saved session file. No usable session, or Zalo rejecting it, is a
 * SessionExpiredError (CLI exit 2); Zalo being unreachable is a LoginUnavailableError (exit 1,
 * retried by launchd), see LoginFailureService. Zalo's answer (accepted / refused) is recorded in
 * session-check.json so status can say whether the saved session still works (QA F4); unreachable records nothing.
 */
async function execute(paths: Paths, log: Logger, login: SessionLogin = zcaLogin, now: () => number = Date.now): Promise<ZaloClient> {
  const session = SessionFileRepository.loadSession(paths.sessionFile);
  if (!session) throw new SessionExpiredError(`Chưa có phiên đăng nhập ở ${paths.sessionFile}. Mở trang cấu hình để đăng nhập: ${NPX_COMMAND} web (hoặc trong terminal: ${NPX_COMMAND} login).`, { reason: "no_session" });
  if (SessionFileRepository.isFakeSession(session)) {
    // checked before zca-js is even loaded: dummy cookies must never reach Zalo's login endpoints
    throw new SessionExpiredError(`File phiên ${paths.sessionFile} do client Zalo giả tạo ra (make dry-run, make qa-daemon hoặc test), `
      + `không phải phiên thật; không dùng để đăng nhập. Dùng thư mục dữ liệu khác, hoặc: ${RELOGIN_ADVICE}`, { reason: "no_session" });
  }
  log.debug(`Dùng phiên đã lưu (${SessionFileRepository.sessionSummary(session)})`);
  // the status of the last HTTP response during login (zca-js leaves it out of its errors)
  const seen: { status: number | null } = { status: null };
  try {
    const client = await login(session, log, (s) => { seen.status = s; });
    SessionCheckRepository.write(paths.dataDir, { verdict: "accepted", at: now(), reason: null });
    return client;
  } catch (err) {
    if (LoginFailureService.isTransient(err, seen.status)) {
      throw new LoginUnavailableError(
        `Không kết nối được tới Zalo để đăng nhập (mạng chưa sẵn sàng hoặc Zalo đang lỗi${seen.status !== null ? `, HTTP ${seen.status}` : ""}): `
        + `${(err as Error).message}. Phiên đã lưu không bị coi là hỏng; thử lại sau.`, { cause: err });
    }
    SessionCheckRepository.write(paths.dataDir, { verdict: "refused", at: now(), reason: "login_failed" });
    throw new SessionExpiredError(
      `Không đăng nhập được bằng phiên đã lưu (có thể đã hết hạn hoặc bị đăng xuất): ${(err as Error).message}. ` +
      RELOGIN_ADVICE, { cause: err });
  }
}

export const ConnectSessionUseCase = { execute } as const;
