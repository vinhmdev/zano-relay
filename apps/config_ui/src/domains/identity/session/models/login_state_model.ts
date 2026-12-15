/** Session and QR-login state of one instance (contract schema LoginState, ADR-0007 §11). */
export type SessionFileState = "saved" | "no_session" | "fake" | "invalid";

/**
 * Whether Zalo accepts the saved session (QA F4), not only whether the file exists: `refused` = Zalo logged it out
 * or it expired, log in again; `unknown` = saved but not tried since.
 */
import type { LoginStateView } from "../../../../shared/format/login_state_format_service.ts";

export type SessionCheckState = "valid" | "refused" | "missing" | "unknown";

export type LoginStatus = "idle" | "waiting_scan" | "scanned" | "succeeded" | "expired" | "failed";

export interface AccountIdentity {
  zalo_uid?: string;
  display_name?: string | null;
}

export interface LoginState {
  session_state: SessionFileState;
  session_check_state?: SessionCheckState;
  session_refused_at?: number | null;
  /** the one login state and its text, as `zano-relay instance status` shows it (QA F4) */
  login_state?: LoginStateView;
  account?: AccountIdentity | null;
  login: {
    status: LoginStatus;
    qr_renewed_at?: number | null;
    reason?: string | null;
    /** the name Zalo gives for the account that scanned, before it confirms */
    scanned_by?: string | null;
  };
  can_restart_daemon?: boolean;
}

/** What the login screen needs from the server; LoginApiAdapter implements it, tests hand in a fake. */
export interface LoginApi {
  getLoginState(instance: string): Promise<LoginState>;
  /** 409 `session_valid_use_force` when the session is valid and `isForced` is false. */
  startLogin(instance: string, isForced: boolean): Promise<LoginState>;
  /** The current QR as a `data:` URL; 404 when no login waits for a scan. */
  getQrDataUrl(instance: string): Promise<string>;
  /** 202 with what launchd says right after; 409 `daemon_not_installed`. */
  restartDaemon(instance: string): Promise<DaemonRestartResult>;
  /** Đăng xuất: stops and removes the background listener, then deletes the saved session; 409 `login_in_progress`. */
  logout(instance: string): Promise<LogoutResult>;
}

/** The body of POST …/logout (ADR-0008): the new login state plus what happened to the session and the listener. */
export interface LogoutResult extends LoginState {
  had_session: boolean;
  is_daemon_removed: boolean;
  daemon_message: string | null;
}

/** The body of POST …/daemon/restart. */
export interface DaemonRestartResult {
  launchd_label?: string;
  exit_code?: number;
  running?: boolean | null;
  pid?: number | null;
}

/** Statuses after which polling stops. */
export const LOGIN_TERMINAL_STATUSES: readonly LoginStatus[] = ["idle", "succeeded", "expired", "failed"];
