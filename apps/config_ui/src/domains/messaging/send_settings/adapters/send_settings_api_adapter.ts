import type { ApiClientAdapter } from "../../../../core/http/api_client_adapter.ts";
import type { components } from "../../../../generated/config_ui_api.ts";
import type { SendSettings, SendSettingsApi } from "../models/send_settings_model.ts";

type SendSettingsWire = components["schemas"]["SendSettings"];
type SendSettingsUpdateWire = components["schemas"]["SendSettingsUpdate"];

const settingsPath = (instance: string): string => `/instances/${encodeURIComponent(instance)}/send-settings`;

/** GET and PUT /instances/{instance}/send-settings (ADR-0010). */
export class SendSettingsApiAdapter implements SendSettingsApi {
  private readonly apiClient: ApiClientAdapter;

  constructor(apiClient: ApiClientAdapter) {
    this.apiClient = apiClient;
  }

  async getSendSettings(instance: string): Promise<SendSettings> {
    const settings: SendSettingsWire = await this.apiClient.getJson<SendSettingsWire>(settingsPath(instance));
    return settings;
  }

  async setSendEnabled(instance: string, isEnabled: boolean): Promise<SendSettings> {
    const body: SendSettingsUpdateWire = { is_send_enabled: isEnabled };
    const settings = await this.apiClient.sendJson<SendSettingsWire>("PUT", settingsPath(instance), body);
    return settings ?? (await this.getSendSettings(instance));
  }
}
