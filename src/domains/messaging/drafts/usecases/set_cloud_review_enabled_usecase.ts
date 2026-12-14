import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import { CloudReviewSettingsRepository } from "../adapters/cloud_review_settings_repository.ts";
import type { CloudReviewSettings } from "../models/cloud_review_settings_model.ts";

/**
 * Read or flip the Cloud review switch (`cloud_review.enabled` in config.yaml) for the config page; no MCP tool can. The
 * daemon reads it at its next tick (every few seconds), so nothing restarts. Leaves the file untouched when it already
 * has that value.
 */
function read(configFile: string): CloudReviewSettings {
  return new CloudReviewSettingsRepository(configFile).read();
}

/** `send.dry_run` as config.yaml says now (the daemon pauses the Cloud review on it every round). */
function isDryRun(configFile: string): boolean {
  return new CloudReviewSettingsRepository(configFile).isDryRun();
}

function execute(configFile: string, isEnabled: boolean, log: Logger): { settings: CloudReviewSettings; isChanged: boolean } {
  const repository = new CloudReviewSettingsRepository(configFile);
  const isChanged = repository.read().isEnabled !== isEnabled && repository.writeEnabled(isEnabled);
  if (isChanged) log.info(`Duyệt nháp trong "Cloud của tôi": ${isEnabled ? "BẬT" : "TẮT"} (bởi trang cấu hình; ${configFile})`);
  return { settings: repository.read(), isChanged };
}

export const SetCloudReviewEnabledUseCase = { read, isDryRun, execute } as const;
