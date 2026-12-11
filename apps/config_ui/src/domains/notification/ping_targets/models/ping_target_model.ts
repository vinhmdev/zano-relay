/** Where an instance sends its notifications (contract schema PingTarget, ADR-0007 §10). The URL is never returned. */
export type PingEvent = "zalo.messages" | "zalo.session_lost" | "zalo.drafts_pending";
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
  kind: "orca" | "n8n" | "custom";
  label: string;
  url_masked: string;
  events: PingEvent[];
  is_enabled: boolean;
  last_test?: PingTestResult | null;
  pending_delivery_count?: number;
  failed_delivery_count?: number;
}

export interface PingTargetList {
  items: PingTarget[];
  upcoming_kinds: UpcomingPingKind[];
}

/** What the screen needs from the server; PingTargetApiAdapter implements it, tests hand in a fake. */
export interface PingTargetApi {
  listPingTargets(instance: string): Promise<PingTargetList>;
}
