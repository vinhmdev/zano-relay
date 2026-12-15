/** Where an instance sends its notifications (contract schema PingTarget, ADR-0007 §10). The URL is never returned. */
export type PingEvent = "zalo.messages" | "zalo.session_lost";
export type PingTargetKind = "orca" | "n8n" | "custom";
export type UpcomingPingKind = "claude_code_channel" | "api_key_runner";

export interface PingTestResult {
  tested_at: number;
  is_ok: boolean;
  http_status?: number | null;
  duration_ms?: number | null;
  error?: string | null;
}

export interface PingTarget {
  target_id: string;
  version: number;
  kind: PingTargetKind;
  label: string;
  url_masked: string;
  events: PingEvent[];
  is_enabled: boolean;
  last_test: PingTestResult | null;
  pending_delivery_count: number;
  failed_delivery_count: number;
}

export interface PingTargetList {
  items: PingTarget[];
  upcoming_kinds: UpcomingPingKind[];
  /** the one target shown still comes from config.yaml; the first change here moves it */
  is_import_pending: boolean;
}

export interface PingTargetCreate {
  kind: PingTargetKind;
  label: string;
  url: string;
  events: PingEvent[];
}

/** Only what changes; `url` only when a new one was pasted. */
export type PingTargetUpdate = Partial<PingTargetCreate> & { version: number; is_enabled?: boolean };

/** What the screen needs from the server; PingTargetApiAdapter implements it, tests hand in a fake. */
export interface PingTargetApi {
  listPingTargets(instance: string): Promise<PingTargetList>;
  addPingTarget(instance: string, target: PingTargetCreate): Promise<PingTarget>;
  updatePingTarget(instance: string, targetId: string, update: PingTargetUpdate): Promise<PingTarget>;
  deletePingTarget(instance: string, targetId: string, version: number): Promise<void>;
  testPingTarget(instance: string, targetId: string): Promise<PingTestResult>;
}
