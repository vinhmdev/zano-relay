import type { Db } from "../../../../core/database/database_adapter.ts";
import { SecretRedactionService } from "../../../../core/logging/secret_redaction_service.ts";
import { ToolResultService } from "../../../../shared/mcp/tool_result_service.ts";
import { NotificationBatchRepository } from "../adapters/notification_batch_repository.ts";
import { SessionIncidentRepository } from "../adapters/session_incident_repository.ts";
import { WebhookDeliveryRepository } from "../adapters/webhook_delivery_repository.ts";
import type { WebhookStatus } from "../models/webhook_status_model.ts";
import type { NotifySettings } from "../models/notify_settings_model.ts";
import { PingTargetError, type PingTargetView } from "../models/ping_target_model.ts";
import type { SessionLostReason } from "../../../identity/session/index.ts";
import { NotificationRuleService } from "../services/notification_rule_service.ts";
import { ManagePingTargetsUseCase } from "./manage_ping_targets_usecase.ts";

/** The targets for a status view: a broken file is reported, never thrown. */
function readTargets(db: Db, settings: NotifySettings): { targets: PingTargetView[]; targetsProblem: string | null } {
  try {
    return { targets: new ManagePingTargetsUseCase(db, settings).list().items, targetsProblem: null };
  } catch (err) {
    if (!(err instanceof PingTargetError)) throw err;
    return { targets: [], targetsProblem: err.message };
  }
}

/** The targets, the outbox, open batches and any open session incident. Read-only: any process may call it. */
function execute(db: Db, settings: NotifySettings): WebhookStatus {
  const deliveries = new WebhookDeliveryRepository(db);
  const pending = deliveries.pendingTimes();
  const problem = deliveries.lastProblem();
  const { targets, targetsProblem } = readTargets(db, settings);
  return {
    enabled: targets.some((t) => t.isEnabled),
    targets,
    targetsProblem,
    deliveries: deliveries.countByStatus(),
    oldestPendingAt: pending.oldestCreatedAt,
    nextAttemptAt: pending.nextAttemptAt,
    lastDeliveredAt: deliveries.lastDeliveredAt(),
    lastProblem: problem
      ? {
        deliveryId: problem.deliveryId, event: problem.event, status: problem.status, attempts: problem.attempts, lastHttpStatus: problem.lastHttpStatus,
        lastError: problem.lastError === null ? null : SecretRedactionService.redactText(problem.lastError), updatedAt: problem.updatedAt,
      }
      : null,
    openBatches: new NotificationBatchRepository(db).countOpenBatches(),
    openIncident: new SessionIncidentRepository(db).openIncident(),
  };
}

/**
 * The status as snake_case JSON with timestamps (`webhook status --json`, MCP `get_sync_status`).
 * Settings come along so an agent sees why a message did or did not notify.
 */
function describe(s: WebhookStatus, settings: NotifySettings, instance: string): Record<string, unknown> {
  const { timestamp } = ToolResultService;
  return {
    enabled: s.enabled,
    /** the first target that is on; every target is in `targets` */
    url: s.targets.find((t) => t.isEnabled)?.urlMasked ?? null,
    targets: s.targets.map((t) => ({
      id: t.targetId, kind: t.kind, label: t.label, url: t.urlMasked, events: t.events, enabled: t.isEnabled, pending: t.pendingDeliveryCount, failed: t.failedDeliveryCount,
    })),
    ...(s.targetsProblem ? { targets_problem: s.targetsProblem } : {}),
    include_self: settings.includeSelf,
    debounce_seconds: settings.debounceMs / 1000,
    max_wait_seconds: settings.maxWaitMs / 1000,
    conversations: settings.conversations,
    deliveries: s.deliveries,
    oldest_pending_at: timestamp(s.oldestPendingAt),
    next_attempt_at: timestamp(s.nextAttemptAt),
    last_delivered_at: timestamp(s.lastDeliveredAt),
    last_problem: s.lastProblem
      ? {
        delivery_id: s.lastProblem.deliveryId, event: s.lastProblem.event, status: s.lastProblem.status, attempts: s.lastProblem.attempts,
        http_status: s.lastProblem.lastHttpStatus, error: s.lastProblem.lastError, at: timestamp(s.lastProblem.updatedAt),
      }
      : null,
    open_batches: s.openBatches,
    session_incident: s.openIncident
      ? {
        id: s.openIncident.id, reason: s.openIncident.reason, since: timestamp(s.openIncident.openedAt),
        // additive: soft reasons (still retrying by itself) are not a lost session, and the advice says what to do
        is_session_lost: !NotificationRuleService.isSoftReason(s.openIncident.reason), advice: NotificationRuleService.sessionLostAdvice(s.openIncident.reason, instance),
      }
      : null,
    delivered_by: "the listener owner (daemon or listen); stdio MCP processes never deliver",
  };
}

/** How `webhook status` names an open incident: a lost session, or a soft one the daemon recovers from by itself. */
function incidentSummary(reason: SessionLostReason, instance: string): { isSessionLost: boolean; advice: string } {
  return { isSessionLost: !NotificationRuleService.isSoftReason(reason), advice: NotificationRuleService.sessionLostAdvice(reason, instance) };
}

/** The open session incident only (read-only), e.g. for whether Zalo refused the saved session (QA F4). */
function openIncident(db: Db): { reason: SessionLostReason; openedAt: number } | null {
  return new SessionIncidentRepository(db).openIncident();
}

export const GetWebhookStatusUseCase = { execute, describe, incidentSummary, openIncident } as const;
