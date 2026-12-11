import type { SessionCredentials } from "../../../../shared/zalo/zalo_client_model.ts";
import { NPX_COMMAND } from "../../../../shared/config/product_name_config.ts";

/** data/session.json: the saved login material plus who it belongs to. */
export interface SessionFile extends SessionCredentials {
  ownId?: string;
  savedAt: number;
  /**
   * Written by a fake Zalo client (tests, `make dry-run`, `make qa-daemon`): dummy credentials that
   * must never reach Zalo's login endpoints. The real binary refuses such a file (QA round 2, N4).
   */
  fake?: true;
}

/**
 * Why the session is lost (glossary "session lost"): one name for login-time and listener-time losses.
 * - `no_session`: no session file, or one written by a fake client;
 * - `login_failed`: Zalo refused the saved session (expired, logged out, unreadable file);
 * - `duplicate_connection`: the listener was closed with code 3000 (Zalo Web opened elsewhere);
 * - `kicked`: the listener was closed with code 3003 (recorded before `listener_kicked` existed; no longer
 *   opened, kept for the incidents already stored);
 * - `login_unavailable`: the daemon's logins could not reach Zalo for too long (30 min or 15 runs in a
 *   row, LoginFailureService). One failed login is never a session loss (see LoginUnavailableError);
 * - `listener_kicked`: another Zalo Web / client holds the account's single web listener: code 3003
 *   (`KICKOUT_BY_WORKER`) or connections Zalo closes right after they open. The session itself still
 *   works; the listener keeps retrying slowly and recovers once the other session is closed.
 *
 * `login_unavailable` and `listener_kicked` are the *soft* reasons (still retrying by itself): any other
 * reason replaces an open soft incident (ReportSessionLostUseCase).
 */
export type SessionLostReason = "no_session" | "login_failed" | "duplicate_connection" | "kicked" | "login_unavailable" | "listener_kicked";

/** What every "no usable session" message says to do: the page first, the terminal login second (npx form, no bare CLI name). */
export const RELOGIN_ADVICE = `Mở trang cấu hình để đăng nhập lại bằng mã QR: ${NPX_COMMAND} web (hoặc trong terminal: ${NPX_COMMAND} login --force).`;

/** No usable saved session: the CLI exits with code 2 and asks for a new QR login (RELOGIN_ADVICE). */
export class SessionExpiredError extends Error {
  override name = "SessionExpiredError";
  readonly reason: Extract<SessionLostReason, "no_session" | "login_failed">;

  constructor(message: string, options: ErrorOptions & { reason?: Extract<SessionLostReason, "no_session" | "login_failed"> } = {}) {
    super(message, options);
    this.reason = options.reason ?? "login_failed";
  }
}

/**
 * Zalo could not be reached while logging in with the saved session (no network yet, DNS, refused,
 * timeout, HTTP 5xx/408/429, a non-JSON answer such as a captive portal). The session may be fine:
 * this is not a session loss by itself. The CLI exits 1, so launchd starts the daemon again; the daemon
 * counts such runs, waits longer before each exit and, past a threshold, opens a `login_unavailable`
 * incident (TrackLoginStreakUseCase, ADR-0004 §7).
 */
export class LoginUnavailableError extends Error {
  override name = "LoginUnavailableError";
}
