import type { Command } from "commander";
import { CliContextAdapter, type CliDeps } from "../../../../shared/cli/cli_context_adapter.ts";
import { ToolResultService } from "../../../../shared/mcp/tool_result_service.ts";
import type { WebhookStatus } from "../models/webhook_status_model.ts";
import type { NotifySettings } from "../models/notify_settings_model.ts";
import { GetWebhookStatusUseCase } from "../usecases/get_webhook_status_usecase.ts";

const at = (ms: number | null): string => ToolResultService.timestamp(ms)?.iso ?? "—";

function text(s: WebhookStatus, settings: NotifySettings, instance: string): string {
  const lines = [
    `Webhook: ${s.enabled ? `BẬT → ${s.maskedUrl ?? ""}` : "TẮT (notify.webhook_url trống)"}`,
    `  gom tin ${settings.debounceMs / 1000}s (tối đa ${settings.maxWaitMs / 1000}s), tin của chính mình: ${settings.includeSelf ? "có" : "không"}, `
      + `hội thoại: ${settings.conversations === "all" ? "tất cả" : settings.conversations.join(", ")}`,
    `  hàng chờ: ${s.deliveries.pending} chờ gửi, ${s.deliveries.delivered} đã gửi, ${s.deliveries.failed} bỏ, ${s.deliveries.cancelled} huỷ; ${s.openBatches} hội thoại đang gom tin`,
    `  chờ gửi lâu nhất từ: ${at(s.oldestPendingAt)}, lần thử kế: ${at(s.nextAttemptAt)}, gửi được gần nhất: ${at(s.lastDeliveredAt)}`,
  ];
  if (s.lastProblem) {
    const p = s.lastProblem;
    lines.push(`  lỗi gần nhất: ${p.deliveryId} (${p.status}, ${p.attempts} lần${p.lastHttpStatus ? `, HTTP ${p.lastHttpStatus}` : ""}) lúc ${at(p.updatedAt)}: ${p.lastError ?? ""}`);
  }
  if (s.openIncident) {
    const i = s.openIncident;
    const { isSessionLost, advice } = GetWebhookStatusUseCase.incidentSummary(i.reason, instance);
    lines.push(isSessionLost
      ? `  MẤT PHIÊN từ ${at(i.openedAt)} (${i.reason}): ${advice}`
      : `  SỰ CỐ (chưa mất phiên, daemon tự thử lại) từ ${at(i.openedAt)} (${i.reason}): ${advice}`);
  } else lines.push("  phiên: không có sự cố đang mở");
  return lines.join("\n");
}

/** `webhook status`: the outbox, open batches and any open session incident (the URL is masked). */
function register(program: Command, deps: CliDeps): void {
  const webhook = program.command("webhook").description("Webhook báo tin mới (notify.webhook_url trong config)");
  webhook.command("status")
    .description("Hàng chờ gửi webhook, lỗi gần nhất và sự cố mất phiên (URL được che)")
    .option("--json", "xuất JSON")
    .action((opts: { json?: boolean }, cmd: Command) => {
      const { paths, config } = CliContextAdapter.resolveContext(cmd);
      CliContextAdapter.withDatabase(paths, (db) => {
        const s = GetWebhookStatusUseCase.execute(db, config.notify);
        deps.out(opts.json ? JSON.stringify(GetWebhookStatusUseCase.describe(s, config.notify, config.instance.name), null, 2) : text(s, config.notify, config.instance.name));
      });
    });
}

export const WebhookHandler = { register } as const;
