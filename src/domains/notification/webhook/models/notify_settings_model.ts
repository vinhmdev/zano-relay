import type { ResolvedConfig } from "../../../../shared/config/app_config.ts";

/** The `notify:` section of config.yaml as resolved (durations in ms; `webhookUrl` null = off). */
export type NotifySettings = ResolvedConfig["notify"];
