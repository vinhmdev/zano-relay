import type { LoginStateView } from "../../../../shared/format/login_state_format_service.ts";

/** One instance in the switcher (contract schema InstanceSummary, ADR-0007 §2). */
export type DaemonState = "running" | "waiting" | "stopped" | "not_installed" | "unknown";

export type SessionFileState = "saved" | "no_session" | "fake" | "invalid";

/** Whether Zalo accepts the saved session (QA F4): `refused` = logged out or expired, log in again. */
export type SessionCheckState = "valid" | "refused" | "missing" | "unknown";

export interface InstanceAccount {
  zalo_uid?: string;
  display_name?: string | null;
}

/** GET /instances: every instance, and the one `zano-relay web` was started for (NAME=), if any. */
export interface InstanceList {
  instances: InstanceSummary[];
  /** the page opens on it; null = no NAME= given: the remembered instance, else the default one */
  startInstance: string | null;
}

export interface InstanceSummary {
  name: string;
  is_default: boolean;
  is_openable: boolean;
  error?: string | null;
  /** an older build made its database: nothing but Nâng cấp works until the owner presses it */
  is_upgrade_needed?: boolean;
  account?: InstanceAccount | null;
  session_state?: SessionFileState;
  session_check_state?: SessionCheckState;
  session_refused_at?: number | null;
  /** the one login state and its text (QA F4) */
  login_state?: LoginStateView;
  daemon_state?: DaemonState;
  pending_draft_count?: number;
}
