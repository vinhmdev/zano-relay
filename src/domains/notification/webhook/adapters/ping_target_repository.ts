import fs from "node:fs";
import { z } from "zod";
import { PrivateFileAdapter } from "../../../../core/filesystem/private_file_adapter.ts";
import { SecretRedactionService } from "../../../../core/logging/secret_redaction_service.ts";
import type { NotifySettings } from "../models/notify_settings_model.ts";
import { PingTargetError, type PingTarget, type PingTargetList } from "../models/ping_target_model.ts";

/** The id of the target made from `notify.webhook_url`, before and after its import (migration 0015 uses it too). */
const CONFIG_TARGET_ID = "config";

const FileSchema = z.object({
  targets: z.array(z.object({
    target_id: z.string().min(1),
    version: z.number().int(),
    kind: z.enum(["orca", "n8n", "custom"]),
    label: z.string(),
    url: z.string().min(1),
    events: z.array(z.enum(["zalo.messages", "zalo.session_lost"])),
    is_enabled: z.boolean(),
    last_test: z.object({
      tested_at: z.number(), is_ok: z.boolean(), http_status: z.number().nullable(), duration_ms: z.number().nullable(), error: z.string().nullable(),
    }).nullable(),
  })),
});

const toTarget = (t: z.infer<typeof FileSchema>["targets"][number]): PingTarget => ({
  targetId: t.target_id, version: t.version, kind: t.kind, label: t.label, url: t.url, events: t.events, isEnabled: t.is_enabled,
  lastTest: t.last_test
    ? { testedAt: t.last_test.tested_at, isOk: t.last_test.is_ok, httpStatus: t.last_test.http_status, durationMs: t.last_test.duration_ms, error: t.last_test.error }
    : null,
});

const toFile = (t: PingTarget): z.infer<typeof FileSchema>["targets"][number] => ({
  target_id: t.targetId, version: t.version, kind: t.kind, label: t.label, url: t.url, events: t.events, is_enabled: t.isEnabled,
  last_test: t.lastTest
    ? { tested_at: t.lastTest.testedAt, is_ok: t.lastTest.isOk, http_status: t.lastTest.httpStatus, duration_ms: t.lastTest.durationMs, error: t.lastTest.error }
    : null,
});

/**
 * Owns `webhook_targets.json` next to the instance's config.yaml: the only place a target's URL is stored (ADR-0007
 * §10). Read again only when the file changed, so a running listener sees an edit on its next look. Every URL read is
 * registered for redaction. While there is no file, `notify.webhook_url` counts as the one target. No backup copy of
 * this file is ever made: it holds secrets.
 */
export class PingTargetRepository {
  private readonly file: string;
  private readonly configUrl: string | null;
  private cache: { stamp: string; targets: PingTarget[] } | null = null;

  constructor(settings: Pick<NotifySettings, "targetsFile" | "webhookUrl">) {
    this.file = settings.targetsFile;
    this.configUrl = settings.webhookUrl;
  }

  /** The targets now. Throws PingTargetError `unreadable` when the file is broken; the message never quotes it. */
  read(): PingTargetList {
    const stat = fs.statSync(this.file, { throwIfNoEntry: false });
    if (!stat) return { targets: this.fromConfig(), isImportPending: this.configUrl !== null };
    const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
    if (this.cache?.stamp !== stamp) this.cache = { stamp, targets: this.parse(stat) };
    return { targets: this.cache.targets, isImportPending: false };
  }

  private fromConfig(): PingTarget[] {
    if (this.configUrl === null) return [];
    return [{
      targetId: CONFIG_TARGET_ID, version: 1, kind: "custom", label: "Webhook trong config.yaml", url: this.configUrl,
      events: ["zalo.messages", "zalo.session_lost"], isEnabled: true, lastTest: null,
    }];
  }

  private parse(stat: fs.Stats): PingTarget[] {
    if (stat.mode & 0o077) throw new PingTargetError("unreadable", `${this.file} đang cho người khác đọc. Chạy: chmod 600 ${this.file}`);
    let targets: PingTarget[];
    try {
      targets = FileSchema.parse(JSON.parse(fs.readFileSync(this.file, "utf8"))).targets.map(toTarget);
    } catch {
      // no detail: a JSON error can quote the text around it, and that text holds URLs
      throw new PingTargetError("unreadable", `${this.file} bị hỏng hoặc sai định dạng nên không đọc được nơi nhận báo tin. Sửa lại file, hoặc xoá file rồi thêm lại nơi nhận.`);
    }
    for (const t of targets) SecretRedactionService.registerSecretUrl(t.url);
    return targets;
  }

  /** Replace the whole list (atomic, 0600). The caller holds the database's write lock, so writers never overlap. */
  write(targets: readonly PingTarget[]): void {
    PrivateFileAdapter.writePrivateFile(this.file, `${JSON.stringify({ targets: targets.map(toFile) }, null, 2)}\n`);
    this.cache = null;
  }
}
