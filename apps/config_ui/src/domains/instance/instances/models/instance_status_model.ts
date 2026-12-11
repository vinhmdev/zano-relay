import type { DaemonState, InstanceAccount, InstanceList, SessionCheckState, SessionFileState } from "./instance_summary_model.ts";

import type { LoginStateView } from "../../../../shared/format/login_state_format_service.ts";

/** Health of one instance (contract schema InstanceStatus, ADR-0007 §12.2). */
export type SendMode = "auto_send" | "draft_only" | "blocked";
export type GroupTrigger = "mention_only" | "needs_answer";

export interface SendSettingsView {
  /** "config" in phase A: the send policy still lives in config.yaml (read-only here) */
  source?: "config" | "database";
  allowlist_count?: number;
  version: number;
  is_mcp_send_enabled: boolean;
  default_user_mode: SendMode;
  default_group_mode: SendMode;
  default_group_trigger: GroupTrigger;
  config: {
    is_send_enabled: boolean;
    is_dry_run: boolean;
    per_minute: number;
    per_hour: number;
    upload_dirs?: string[];
    config_file: string;
    is_allowlist_ignored?: boolean;
  };
  updated_at?: number | null;
  updated_by?: "import" | "owner_ui" | "cli" | null;
}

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
    pending_delivery_count?: number;
    failed_delivery_count?: number;
  };
  send: SendSettingsView;
  pending_draft_count?: number;
  /** false until drafts are built: the drafts card is hidden */
  is_draft_feature_ready?: boolean;
}

/** What the instance screens need from the server; InstanceApiAdapter implements it, tests hand in a fake. */
export interface InstanceApi {
  listInstances(): Promise<InstanceList>;
  getInstanceStatus(instance: string): Promise<InstanceStatus>;
}
