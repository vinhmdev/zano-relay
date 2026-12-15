-- 0015: one outbox row per webhook target (notification/webhook, ADR-0007 §10). Additive on purpose: an agent's MCP
-- process can apply this while the previous release's listener is still running, and that listener must go on queueing
-- and sending (ADR-0007, "Upgrade on request").
--   webhook_deliveries.target_id    which target of webhook_targets.json the row goes to; the table never holds the
--                                   target's URL, and there is no foreign key. 'config' is the one target there was,
--                                   `notify.webhook_url`, before and after its import: rows queued before this
--                                   migration, and rows v0.1.1 queues after it, belong to it.
--   webhook_deliveries.delivery_id  stays UNIQUE, the row's key. For the target 'config' it is the id the receiver
--                                   sees, as before; for any other target it is '<that id>@<target_id>', so the same
--                                   notification goes once to each target. The payload and the header always carry
--                                   the id without the suffix (WebhookDeliveryRepository).

ALTER TABLE webhook_deliveries ADD COLUMN target_id TEXT NOT NULL DEFAULT 'config';

-- the delivery loop asks every second which targets have due rows, then takes each target's oldest one;
-- ix_webhook_deliveries_due (status, next_attempt_at) stays for the previous release
CREATE INDEX ix_webhook_deliveries_target_due ON webhook_deliveries (status, target_id, next_attempt_at);
