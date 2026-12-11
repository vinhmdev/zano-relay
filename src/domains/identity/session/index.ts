/**
 * identity/session: login (QR), the saved session file, the logged-in Zalo client, and the streak of
 * logins that could not reach Zalo. Owns table `login_unavailable_streak`.
 */
export { LoginUnavailableError, SessionExpiredError, type SessionLostReason } from "./models/session_file_model.ts";
export type { SessionState } from "./models/session_state_model.ts";
export type { DaemonStopResult } from "./models/daemon_stop_result_model.ts";
export type { LoginStateInput, LoginStateView, SessionCheck, SessionRefusal } from "./models/session_check_model.ts";
export { LoginStateService } from "./services/login_state_service.ts";
export { CheckSessionUseCase } from "./usecases/check_session_usecase.ts";
export { ConnectSessionUseCase } from "./usecases/connect_session_usecase.ts";
export { DeleteSessionFilesUseCase } from "./usecases/delete_session_files_usecase.ts";
export { LoginLockUseCase } from "./usecases/login_lock_usecase.ts";
export { LoginWithQrUseCase } from "./usecases/login_with_qr_usecase.ts";
export { PersistSessionUseCase } from "./usecases/persist_session_usecase.ts";
export { SessionHandler } from "./interface/session_handler.ts";
export { LoginHttpHandler } from "./interface/login_http_handler.ts";
export type { QrLoginDriver } from "./usecases/run_qr_login_usecase.ts";
export { TrackLoginStreakUseCase } from "./usecases/track_login_streak_usecase.ts";

export const SESSION_OWNED_TABLES = ["login_unavailable_streak"] as const;
