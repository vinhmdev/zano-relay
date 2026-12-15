/** What a notification is about (`event` in the JSON body and in `webhook_deliveries.event`). */
export type WebhookEvent = "zalo.messages" | "zalo.session_lost";

/**
 * pending: waiting for its next attempt · delivered: a 2xx came back · failed: given up (logged) ·
 * cancelled: no longer true before it could be sent (a session_lost whose incident is over), or its target
 * was turned off or deleted.
 */
export type WebhookDeliveryStatus = "pending" | "delivered" | "failed" | "cancelled";

import type { WebhookNotification } from "./webhook_notification_model.ts";

/** One outbox row (`webhook_deliveries`): a notification on its way to one target. */
export interface WebhookDelivery {
  id: number;
  /** stable id inside the payload, for the receiver to drop duplicates */
  deliveryId: string;
  /** which target of webhook_targets.json it goes to */
  targetId: string;
  event: WebhookEvent;
  accountId: number | null;
  conversationId: number | null;
  /** the queued JSON body (no message content, no URL); `instance` and `account_zalo_uid` are added when it is POSTed */
  payloadJson: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  nextAttemptAt: number;
  lastHttpStatus: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

/** A row to enqueue: `delivery_id` and `event` come from the payload itself. */
export interface WebhookDeliveryInput {
  targetId: string;
  payload: WebhookNotification;
  accountId: number | null;
  conversationId: number | null;
}
