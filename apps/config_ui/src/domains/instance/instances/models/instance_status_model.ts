import type { DaemonState, InstanceAccount, InstanceList, SessionCheckState, SessionFileState } from "./instance_summary_model.ts";

import type { LoginStateView } from "../../../../shared/format/login_state_format_service.ts";

/**
 * Health of one instance (contract schema InstanceStatus, ADR-0007 §12.2). Its `send` block is not read here: the send
 * switch card loads `/send-settings` itself (messaging/send_settings, ADR-0010).
 */
export interface InstanceStatus {
  name: string;
  is_default?: boolean;
  account?: InstanceAccount | null;
  daemon: {
    launchd_label?: string;
    state?: DaemonState;
    /** launchd has a job with this label that runs another config or data dir: not this instance's (QA F1) */
    is_label_used_elsewhere?: boolean;
    /** launchd has a job with this label whose arguments cannot be read: state unknown, never restarted */
    is_job_unreadable?: boolean;
    lease_holder?: "daemon" | "listen" | "phone_sync" | null;
    lease_heartbeat_age_ms?: number | null;
  };
  session: {
    file_state?: SessionFileState;
    /** whether Zalo accepts it, not only whether the file exists (QA F4) */
    state?: SessionCheckState;
    refused_at?: number | null;
    refused_reason?: string | null;
    accepted_at?: number | null;
    /** the one login state and its text, as `zano-relay instance status` shows it */
    login_state?: LoginStateView;
    login_unavailable_streak?: number;
    open_incident_since?: number | null;
    /** the open incident: is_session_lost = a new login is needed; otherwise a soft incident with its own advice */
    incident?: { reason?: string; since?: number; is_session_lost?: boolean; advice?: string } | null;
  };
  last_sync_finished_at?: number | null;
  webhook?: {
    is_configured?: boolean;
    /** targets that are on */
    target_count?: number;
    pending_delivery_count?: number;
    failed_delivery_count?: number;
  };
  pending_draft_count?: number;
  /** false hides the drafts card (servers from before the Nháp screen) */
  is_draft_feature_ready?: boolean;
}

/** What POST …/upgrade did (contract schema UpgradeResult). */
export interface UpgradeResult {
  applied_migration_count: number;
  is_listener_reinstalled: boolean;
  /** for the owner; says what to press when the listener did not come back */
  message: string;
}

/** What the instance screens need from the server; InstanceApiAdapter implements it, tests hand in a fake. */
export interface InstanceApi {
  listInstances(): Promise<InstanceList>;
  getInstanceStatus(instance: string): Promise<InstanceStatus>;
  /** 409 `refused` while another process holds the listener, it cannot be stopped, or a step failed */
  upgradeInstance(instance: string): Promise<UpgradeResult>;
}
