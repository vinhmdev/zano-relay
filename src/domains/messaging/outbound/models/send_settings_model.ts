/**
 * The `send` section of config.yaml as the config page and the CLI show it (ADR-0010). `isEnabled` is the **send
 * switch** ("Cho phép gửi tin qua Zalo", `send.enabled`): the one value they change, and the one every write re-reads,
 * so a change reaches running MCP servers at their next write. The other values are read when a process starts.
 */
export interface SendSettings {
  isEnabled: boolean;
  isDryRun: boolean;
  perMinute: number;
  perHour: number;
  allowlistCount: number;
  /** `send.allowlist` as written: read only to tell whether it changed after its one-time import */
  allowlist: string[];
  /** as written in the file (relative paths are relative to its folder) */
  uploadDirs: string[];
  /** the config.yaml they live in; when it does not exist every value is its default (sending off) */
  configFile: string;
}

/** Who flipped the send switch (the log line says it): the config page or the CLI. Agents never can. */
export type SendSwitchChanger = "owner_ui" | "cli";
