import { performance } from "node:perf_hooks";
import type { Db } from "../../../../core/database/database_adapter.ts";
import { ToolResultService } from "../../../../shared/mcp/tool_result_service.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import { PingTargetRepository } from "../adapters/ping_target_repository.ts";
import { WebhookHttpAdapter, type FetchLike } from "../adapters/webhook_http_adapter.ts";
import type { NotifySettings } from "../models/notify_settings_model.ts";
import { PingTargetError, type PingTestResult } from "../models/ping_target_model.ts";
import type { TestNotification } from "../models/webhook_notification_model.ts";
import { DeliveryPolicyService } from "../services/delivery_policy_service.ts";
import { ManagePingTargetsUseCase } from "./manage_ping_targets_usecase.ts";

const TEST_TIMEOUT_MS = 10_000;

/**
 * "Gửi thử": POST one `zalo.test` event to one target now, from this process and outside the outbox, and keep the
 * result with the target, unless its URL changed meanwhile (ADR-0007 §10). A target that is off can be tested before it
 * is turned on. An Orca target starts a real bot run: the caller warns first.
 */
async function execute(db: Db, settings: NotifySettings, instance: string, targetId: string, deps: { now?: () => number; fetch?: FetchLike; signal?: AbortSignal } = {}): Promise<PingTestResult> {
  const now = deps.now ?? Date.now;
  const target = new PingTargetRepository(settings).read().targets.find((t) => t.targetId === targetId);
  if (!target) throw new PingTargetError("not_found", `Không có nơi nhận ${targetId}; có thể đã bị xoá.`);
  const testedAt = now();
  const accounts = ListAccountsUseCase.execute(db);
  const accountZaloUid = accounts.length === 1 ? accounts[0]?.zaloUid ?? null : null;
  const payload: TestNotification = {
    event: "zalo.test", subject: "zalo:test", is_test: true, message: "Tin thử từ Zano-relay: không có tin nhắn Zalo nào, không cần làm gì.",
    sent_at: ToolResultService.timestamp(testedAt)?.iso ?? new Date(testedAt).toISOString(), delivery_id: `zalo.test:${targetId}:${testedAt}`,
    instance, account_zalo_uid: accountZaloUid,
  };
  const startedAt = performance.now();
  const res = await WebhookHttpAdapter.post(target.url, JSON.stringify(payload), {
    timeoutMs: TEST_TIMEOUT_MS, event: payload.event, deliveryId: payload.delivery_id, instance, accountZaloUid,
    ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(deps.signal ? { signal: deps.signal } : {}),
  });
  const isOk = res.kind === "response" && DeliveryPolicyService.classify(res.httpStatus) === "delivered";
  const result: PingTestResult = {
    testedAt, isOk, httpStatus: res.kind === "response" ? res.httpStatus : null, durationMs: Math.round(performance.now() - startedAt),
    error: isOk ? null : res.kind === "response" ? `bên nhận trả HTTP ${res.httpStatus}` : res.error,
  };
  new ManagePingTargetsUseCase(db, settings, now).recordTest(targetId, target.url, result);
  return result;
}

export const TestPingTargetUseCase = { execute } as const;
