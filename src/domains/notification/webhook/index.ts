/**
 * notification/webhook: tells the owner's webhook (e.g. an Orca `webhook.call` automation) that new
 * messages arrived, or that the Zalo session was lost. Debounced per conversation, durable outbox with one row per
 * target, delivered only by the listener owner. Owns tables `notification_batches`, `webhook_deliveries`
 * and `session_incidents` (ADR-0004), and the file `webhook_targets.json` (ADR-0007 §10).
 */
export { RunWebhookUseCase, type WebhookRunDeps } from "./usecases/run_webhook_usecase.ts";
export { GetWebhookStatusUseCase } from "./usecases/get_webhook_status_usecase.ts";
export { WebhookHandler } from "./interface/webhook_handler.ts";
export { PingTargetHandler } from "./interface/ping_target_handler.ts";
export { PingTargetHttpHandler } from "./interface/ping_target_http_handler.ts";

export const WEBHOOK_OWNED_TABLES = ["notification_batches", "webhook_deliveries", "session_incidents"] as const;
