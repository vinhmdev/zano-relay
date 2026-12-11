import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import { SendSettingsRepository } from "../adapters/send_settings_repository.ts";
import type { SendSettings, SendSwitchChanger } from "../models/send_settings_model.ts";

const CHANGER_LABELS: Record<SendSwitchChanger, string> = { owner_ui: "trang cấu hình", cli: "lệnh config send" };

/**
 * Flip the send switch (`send.enabled` in config.yaml, ADR-0010) for the config page or the CLI; there is no MCP path.
 * Every process reads the switch at its next write, so nothing restarts. Leaves the file untouched when it already
 * has that value. Returns the settings as the file now says.
 */
function execute(configFile: string, isEnabled: boolean, changedBy: SendSwitchChanger, log: Logger): { settings: SendSettings; isChanged: boolean } {
  const repository = new SendSettingsRepository(configFile);
  const isChanged = repository.read().isEnabled !== isEnabled && repository.writeEnabled(isEnabled);
  if (isChanged) log.info(`Công tắc gửi tin qua Zalo: ${isEnabled ? "BẬT" : "TẮT"} (bởi ${CHANGER_LABELS[changedBy]}; ${configFile})`);
  return { settings: repository.read(), isChanged };
}

export const SetSendEnabledUseCase = { execute } as const;
