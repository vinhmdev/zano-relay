import type { SessionIncident } from "./session_incident_model.ts";
import type { WebhookDelivery, WebhookDeliveryStatus } from "./webhook_delivery_model.ts";

/** What `webhook status` and MCP `get_sync_status` show. The URL is masked, errors are redacted. */
export interface WebhookStatus {
  enabled: boolean;
  /** `https://host/[REDACTED]`, or null when off */
  maskedUrl: string | null;
  deliveries: Record<WebhookDeliveryStatus, number>;
  oldestPendingAt: number | null;
  nextAttemptAt: number | null;
  lastDeliveredAt: number | null;
  /** the most recent failed row, or the most recent pending row that already failed an attempt */
  lastProblem: Pick<WebhookDelivery, "deliveryId" | "event" | "status" | "attempts" | "lastHttpStatus" | "lastError" | "updatedAt"> | null;
  openBatches: number;
  openIncident: SessionIncident | null;
}
