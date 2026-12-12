import { AppConfig } from "../../../../shared/config/app_config.ts";
import type { SendSettings } from "../models/send_settings_model.ts";

/**
 * The `send` section of one config.yaml, read from disk on every call (never cached) and `send.enabled` written in
 * place, comments kept (AppConfig.setConfigValue, ADR-0010). A broken or world-readable file is a ConfigError.
 */
export class SendSettingsRepository {
  private readonly configFile: string;

  constructor(configFile: string) {
    this.configFile = configFile;
  }

  read(): SendSettings {
    const send = AppConfig.readConfigFileNow(this.configFile).send;
    return {
      isEnabled: send.enabled, isDryRun: send.dry_run, perMinute: send.per_minute, perHour: send.per_hour,
      allowlistCount: send.allowlist.length, allowlist: send.allowlist, uploadDirs: send.upload_dirs, configFile: this.configFile,
    };
  }

  /** Set `send.enabled`; false when the file already said so (it is then not touched). */
  writeEnabled(isEnabled: boolean): boolean {
    return AppConfig.setConfigValue(this.configFile, ["send", "enabled"], isEnabled);
  }
}
