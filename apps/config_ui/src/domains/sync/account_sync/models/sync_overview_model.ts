/** Sync state of one instance (contract schemas SyncOverview, SyncRun, PhoneSyncRequest; ADR-0007 §5). */
export type SyncRunStatus = "running" | "done" | "error" | "stopped";
export type SyncScope = "all" | "contacts" | "groups";

/** What periodic sync pulls (config `sync.scopes`). */
export type PeriodicSyncScope = "contacts" | "groups" | "group_history";
export type PhoneSyncStatus = "queued" | "running" | "done" | "error" | "cancelled";

export interface SyncRun {
  id: number;
  kind?: string;
  status: SyncRunStatus;
  started_at?: number;
  finished_at?: number | null;
  summary?: Record<string, unknown>;
  reason?: string | null;
  /** a sync that pulled history from the phone (ADR-0009) */
  phone_sync?: boolean;
  /** start of that phone sync's range, 0 = all history; null when not kept (other syncs, older runs) */
  phone_since_ms?: number | null;
}

/** Where a running phone sync stands (contract PhoneSyncProgress, ADR-0009). */
export interface PhoneSyncProgress {
  stage: "waiting_phone" | "receiving" | "resolving_ids" | "saving";
  phone_status?: PhoneSyncPhoneStatus | null;
  conversations_total: number | null;
  conversations_received: number;
  messages_received: number;
  id_lookups: number;
  updated_at: number;
}

export type PhoneSyncPhoneStatus =
  | "active" | "idle" | "waiting_confirm" | "confirmed" | "confirmed_without_prompt"
  | "rejected" | "cancelled" | "busy" | "low_storage" | "logged_out";

/** The range the owner picks for a phone sync: a number of days back, a start date, or all history (ADR-0009). */
export type PhoneSyncRange = { kind: "days"; days: number } | { kind: "date"; date: string } | { kind: "all" };

export interface PhoneSyncRequest {
  id: number;
  status: PhoneSyncStatus;
  run_by?: "daemon" | "ui";
  /** start of the requested range; 0 = all history */
  since_ms?: number;
  progress?: PhoneSyncProgress | null;
  requested_at?: number;
  started_at?: number | null;
  finished_at?: number | null;
  result?: Record<string, unknown> | null;
  reason?: string | null;
  /** the SyncRun it started; null while queued or when it ended before a run started */
  run_id?: number | null;
}

/** The open phone sync request and the recent failed ones with their reason (contract PhoneSyncRequestList). */
export interface PhoneSyncRequestList {
  open_request: PhoneSyncRequest | null;
  recent_requests: PhoneSyncRequest[];
}

export interface SyncOverview {
  periodic_sync?: {
    is_enabled?: boolean;
    interval_minutes?: number;
    scopes?: PeriodicSyncScope[];
  };
  recent_runs?: SyncRun[];
  conversation_count?: number;
  message_count?: number;
}

/** What the sync screen needs from the server; SyncApiAdapter implements it, tests hand in a fake. */
export interface SyncApi {
  getSyncOverview(instance: string): Promise<SyncOverview>;
  /** 202 with the run; 409 `busy` when another sync runs for the account. */
  startSyncRun(instance: string, scope: SyncScope): Promise<SyncRun>;
  getSyncRun(instance: string, runId: number): Promise<SyncRun>;
  /** `since`: relative like `7d` (no day cap), a date `2025-01-01`, or `all` (ADR-0009); the server checks it. */
  requestPhoneSync(instance: string, since: string): Promise<PhoneSyncRequest>;
  getPhoneSyncRequest(instance: string, requestId: number): Promise<PhoneSyncRequest>;
  /**
   * The open (queued or running) phone sync request, so a reloaded page or a second tab picks it up again, and the
   * recent failed ones with their reason (ADR-0009).
   */
  getPhoneSyncRequests(instance: string): Promise<PhoneSyncRequestList>;
}
