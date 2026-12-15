import { randomBytes } from "node:crypto";
import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { SecretRedactionService } from "../../../../core/logging/secret_redaction_service.ts";
import { AppConfig } from "../../../../shared/config/app_config.ts";
import { PingTargetRepository } from "../adapters/ping_target_repository.ts";
import { WebhookDeliveryRepository } from "../adapters/webhook_delivery_repository.ts";
import type { NotifySettings } from "../models/notify_settings_model.ts";
import { PingTargetError, type PingTarget, type PingTargetView, type PingTestResult } from "../models/ping_target_model.ts";

const MAX_TARGETS = 20;

/** A new target as the owner gives it; the id and version are made here. */
export type PingTargetInput = Pick<PingTarget, "kind" | "label" | "url" | "events" | "isEnabled">;

/** A URL the owner typed, checked before it is stored; the message never repeats it. */
function checkedUrl(url: string): string {
  const value = url.trim();
  const problem = AppConfig.webhookUrlProblem(value);
  if (problem) throw new PingTargetError("invalid", `Địa chỉ nhận: ${problem}`);
  const { username, password } = new URL(value);
  // fetch refuses such a URL, so every delivery would fail
  if (username || password) throw new PingTargetError("invalid", "Địa chỉ nhận: không nhận URL có tên đăng nhập hay mật khẩu ở trước tên máy chủ");
  SecretRedactionService.registerSecretUrl(value);
  return value;
}

/**
 * The owner's changes to the ping targets (page and CLI; no MCP tool reaches this, ADR-0007 §10). Each change reads,
 * checks and rewrites webhook_targets.json inside one write transaction of the instance's database, so the page, the
 * CLI and the listener never overwrite each other, and the rows of a target turned off or deleted are cancelled with
 * it. The first change also stores the target that was still `notify.webhook_url`.
 */
export class ManagePingTargetsUseCase {
  private readonly db: Db;
  private readonly settings: NotifySettings;
  private readonly file: PingTargetRepository;
  private readonly deliveries: WebhookDeliveryRepository;

  constructor(db: Db, settings: NotifySettings, now: () => number = Date.now) {
    this.db = db;
    this.settings = settings;
    this.file = new PingTargetRepository(settings);
    this.deliveries = new WebhookDeliveryRepository(db, now);
  }

  list(): { items: PingTargetView[]; isImportPending: boolean } {
    const { targets, isImportPending } = this.file.read();
    return { items: targets.map((t) => this.view(t)), isImportPending };
  }

  add(input: PingTargetInput): PingTargetView {
    const target: PingTarget = { ...input, url: checkedUrl(input.url), targetId: `t-${randomBytes(4).toString("hex")}`, version: 1, lastTest: null };
    this.change((targets) => {
      if (targets.length >= MAX_TARGETS) throw new PingTargetError("invalid", `Mỗi tài khoản có tối đa ${MAX_TARGETS} nơi nhận; xoá bớt rồi thêm lại.`);
      return [...targets, target];
    });
    return this.view(target);
  }

  /** `version`: the one the caller last read; null (the CLI) takes the target as it is now. */
  update(targetId: string, version: number | null, patch: Partial<PingTargetInput>): PingTargetView {
    const url = patch.url === undefined ? undefined : checkedUrl(patch.url);
    let updated: PingTarget | null = null;
    this.change((targets) => {
      const current = this.find(targets, targetId, version);
      // the last test says nothing about a new URL
      const next: PingTarget = { ...current, ...patch, ...(url === undefined ? {} : { url, lastTest: null }), version: current.version + 1 };
      updated = next;
      if (!next.isEnabled) this.deliveries.cancelPending({ targetId }, "nơi nhận đã tắt trước khi gửi được");
      return targets.map((t) => (t.targetId === targetId ? next : t));
    });
    return this.view(updated as unknown as PingTarget);
  }

  remove(targetId: string, version: number | null): void {
    this.change((targets) => {
      this.find(targets, targetId, version);
      this.deliveries.cancelPending({ targetId }, "nơi nhận đã xoá trước khi gửi được");
      return targets.filter((t) => t.targetId !== targetId);
    });
  }

  /**
   * Keep what "Gửi thử" to `testedUrl` gave; not a change of the target, so its version stays. A target deleted or given
   * another URL while the test ran is left alone: the result says nothing about it.
   */
  recordTest(targetId: string, testedUrl: string, lastTest: PingTestResult): void {
    this.change((targets) => targets.map((t) => (t.targetId === targetId && t.url === testedUrl ? { ...t, lastTest } : t)));
  }

  /**
   * Move `notify.webhook_url` into webhook_targets.json, once. `ignored`: the file exists already and no target has
   * that URL, so the key has no effect any more.
   */
  importConfigUrl(): "imported" | "ignored" | "nothing" {
    const { webhookUrl } = this.settings;
    if (webhookUrl === null) return "nothing";
    const now = this.file.read();
    if (!now.isImportPending) return now.targets.some((t) => t.url === webhookUrl) ? "nothing" : "ignored";
    this.change((targets) => targets);
    return "imported";
  }

  private change(fn: (targets: PingTarget[]) => PingTarget[]): void {
    DatabaseAdapter.transaction(this.db, () => this.file.write(fn(this.file.read().targets)));
  }

  private find(targets: readonly PingTarget[], targetId: string, version: number | null): PingTarget {
    const t = targets.find((x) => x.targetId === targetId);
    if (!t) throw new PingTargetError("not_found", `Không có nơi nhận ${targetId}; có thể đã bị xoá.`);
    if (version !== null && t.version !== version) throw new PingTargetError("version_conflict", "Nơi nhận này vừa được đổi ở nơi khác. Tải lại rồi sửa lại.");
    return t;
  }

  private view({ url, ...target }: PingTarget): PingTargetView {
    const counts = this.deliveries.countByTarget().get(target.targetId);
    return {
      ...target, urlMasked: SecretRedactionService.maskUrlWithTail(url),
      pendingDeliveryCount: counts?.pending ?? 0, failedDeliveryCount: counts?.failed ?? 0,
    };
  }

  /** Contract PingTarget (the page) and `ping-targets list --json`. */
  static describe(t: PingTargetView): Record<string, unknown> {
    return {
      target_id: t.targetId, version: t.version, kind: t.kind, label: t.label, url_masked: t.urlMasked, events: t.events, is_enabled: t.isEnabled,
      last_test: t.lastTest ? ManagePingTargetsUseCase.describeTest(t.lastTest) : null,
      pending_delivery_count: t.pendingDeliveryCount, failed_delivery_count: t.failedDeliveryCount,
    };
  }

  /** Contract PingTestResult. */
  static describeTest(r: PingTestResult): Record<string, unknown> {
    return { tested_at: r.testedAt, is_ok: r.isOk, http_status: r.httpStatus, duration_ms: r.durationMs, error: r.error };
  }
}
