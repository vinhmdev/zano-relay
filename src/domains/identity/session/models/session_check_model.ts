/**
 * Whether Zalo accepts the saved session (QA F4), as opposed to whether session.json merely exists:
 * `valid` Zalo accepted it (last login with it, or a QR login) · `refused` Zalo refused it after it was saved
 * (expired or logged out: log in again) · `missing` no usable session file · `unknown` a session is saved but no
 * process has logged in with it since (no verdict yet).
 */
export type SessionCheckState = "valid" | "refused" | "missing" | "unknown";

/** The last verdict a process got from Zalo with the saved session (`<data dir>/session-check.json`). */
export interface SessionVerdict {
  verdict: "accepted" | "refused";
  /** when (ms) */
  at: number;
  /** why it was refused (SessionLostReason), null when accepted */
  reason: string | null;
}

/** A refusal seen elsewhere, e.g. the open session incident of the daemon (ADR-0004). */
export interface SessionRefusal {
  at: number;
  reason: string;
}

export interface SessionCheck {
  state: SessionCheckState;
  /** when Zalo last refused this session (null unless `refused`) */
  refusedAt: number | null;
  refusedReason: string | null;
  /** when Zalo last accepted it (null unless `valid`) */
  acceptedAt: number | null;
}

/** Other signs of Zalo's answer that a status reader has (the open session incident, the listener's connect, a log). */
export interface SessionEvidence {
  /** refusals seen elsewhere: the open login_failed / kicked incident, a "could not log in" line in daemon.log */
  refusals?: SessionRefusal[];
  /** times Zalo accepted the session: the listener connected (it needs a valid session) */
  acceptedAt?: number[];
}

/**
 * The one login state every surface shows (QA F4): CLI `instances` / `instance status` / `make status`, their JSON,
 * the config UI. Never "logged in" from the file alone.
 */
export type LoginStateCode =
  | "not_logged_in" // no usable session.json
  | "logged_out" // Zalo refused the saved session: log in again
  | "connected" // a listener (the daemon) is running and connected: a real connect event, not the file
  | "running_not_connected" // the daemon runs (or holds the listener) but is not connected now
  | "saved_stopped" // a session is saved, the daemon is installed but not running
  | "saved_not_installed" // a session is saved, no daemon is installed
  | "saved_unknown"; // a session is saved, whether a daemon runs is unknown (no launchd here)

/** What the status reader knows about the processes, beside the session check. */
export interface LoginStateInput {
  check: SessionCheck;
  /** the instance's launchd job; "unknown" when launchd is not available */
  daemon: "running" | "stopped" | "not_installed" | "unknown";
  /** the live listener lease (fresh heartbeat), and whether its listener is connected now */
  listener: { holderKind: "daemon" | "listen" | "phone_sync"; isConnected: boolean } | null;
}

export interface LoginStateView {
  code: LoginStateCode;
  /** Vietnamese, as every surface shows it */
  text: string;
  /** when Zalo refused the session (logged_out only) */
  refusedAt: number | null;
}
