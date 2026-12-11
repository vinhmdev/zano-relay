import { SendSettingsRepository } from "../adapters/send_settings_repository.ts";
import type { SendSettings } from "../models/send_settings_model.ts";

/** The send settings as config.yaml says now (re-read on every call; ConfigError when the file cannot be read). */
function execute(configFile: string): SendSettings {
  return new SendSettingsRepository(configFile).read();
}

export const GetSendSettingsUseCase = { execute } as const;
