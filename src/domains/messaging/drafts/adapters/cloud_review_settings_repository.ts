import { AppConfig } from "../../../../shared/config/app_config.ts";
import type { CloudReviewSettings } from "../models/cloud_review_settings_model.ts";

/**
 * `cloud_review.enabled` of one config.yaml, read from disk on every call and written in place, comments kept
 * (AppConfig.setConfigValue, as the send switch, ADR-0010). A broken or world-readable file is a ConfigError.
 */
export class CloudReviewSettingsRepository {
  private readonly configFile: string;

  constructor(configFile: string) {
    this.configFile = configFile;
  }

  read(): CloudReviewSettings {
    return { isEnabled: AppConfig.readConfigFileNow(this.configFile).cloud_review.enabled, configFile: this.configFile };
  }

  /** `send.dry_run` as the file says now (the daemon's write pipeline keeps the value it started with). */
  isDryRun(): boolean {
    return AppConfig.readConfigFileNow(this.configFile).send.dry_run;
  }

  /** Set `cloud_review.enabled`; false when the file already said so (it is then not touched). */
  writeEnabled(isEnabled: boolean): boolean {
    return AppConfig.setConfigValue(this.configFile, ["cloud_review", "enabled"], isEnabled);
  }
}
