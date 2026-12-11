/**
 * The send settings of one instance (contract SendSettings, ADR-0010): `is_send_enabled` is the send switch
 * "Cho phép gửi tin qua Zalo" (`send.enabled` in config.yaml), the one value the page changes; the rest is read-only.
 */
export interface SendSettings {
  is_send_enabled: boolean;
  allowlist_count?: number;
  /** the CLI command that flips the switch for this instance */
  cli_command?: string;
  /** why config.yaml cannot be read now; the switch then reads as off and cannot be changed */
  config_problem?: string | null;
  config: {
    is_dry_run: boolean;
    per_minute: number;
    per_hour: number;
    config_file: string;
  };
}

/** What the send switch card needs from the server; SendSettingsApiAdapter implements it, tests hand in a fake. */
export interface SendSettingsApi {
  getSendSettings(instance: string): Promise<SendSettings>;
  /** turn sending on or off; resolves to the settings as the file now says */
  setSendEnabled(instance: string, isEnabled: boolean): Promise<SendSettings>;
}
