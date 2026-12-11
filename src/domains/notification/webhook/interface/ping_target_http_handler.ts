import { SecretRedactionService } from "../../../../core/logging/secret_redaction_service.ts";
import { UiResponseService } from "../../../../shared/ui/ui_response_service.ts";
import type { UiRoute } from "../../../../shared/ui/ui_route_model.ts";
import { GetWebhookStatusUseCase } from "../usecases/get_webhook_status_usecase.ts";

const { json } = UiResponseService;

/** Later kinds of ping shown as disabled cards (ADR-0007 §8.2, §10). */
const UPCOMING_KINDS = ["claude_code_channel", "api_key_runner"] as const;

/**
 * Báo tin, read-only (ADR-0007 §10, phase A): today an instance has one webhook target, `notify.webhook_url` in its
 * config.yaml. GET `/ping-targets` shows it masked (`https://<host>/…<last 4>`; the URL itself is never returned) with
 * its delivery counts. Several targets, `webhook_targets.json`, editing and Test come with phase B.
 */
function routes(): UiRoute[] {
  return [
    {
      method: "GET", path: "/ping-targets", handle: (_req, ctx) => {
        const url = ctx.config.notify.webhookUrl;
        const status = GetWebhookStatusUseCase.execute(ctx.db, ctx.config.notify);
        const items = url
          ? [{
            target_id: "config", version: 0, kind: "custom", label: "notify.webhook_url (config.yaml)",
            url_masked: SecretRedactionService.maskUrlWithTail(url), events: ["zalo.messages", "zalo.session_lost"], is_enabled: true,
            last_test: null, pending_delivery_count: status.deliveries.pending, failed_delivery_count: status.deliveries.failed,
            source: "config", config_file: ctx.config.source.path,
          }]
          : [];
        return json({ items, upcoming_kinds: UPCOMING_KINDS, is_read_only: true, config_file: ctx.config.source.path });
      },
    },
  ];
}

export const PingTargetHttpHandler = { routes } as const;
