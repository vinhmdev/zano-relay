import { z } from "zod";
import { ConfigError } from "../../../../shared/config/app_config.ts";
import { ProductNameConfig } from "../../../../shared/config/product_name_config.ts";
import { UiHttpError, UiResponseService } from "../../../../shared/ui/ui_response_service.ts";
import type { UiInstanceContext, UiRoute } from "../../../../shared/ui/ui_route_model.ts";
import type { SendSettings } from "../models/send_settings_model.ts";
import { GetSendSettingsUseCase } from "../usecases/get_send_settings_usecase.ts";
import { SetSendEnabledUseCase } from "../usecases/set_send_enabled_usecase.ts";

const { json, parseBody } = UiResponseService;

/**
 * PUT body (contract SendSettingsUpdate): only the send switch can change from the page today. `version` stays 0 while
 * the settings live in config.yaml (`source: config`): the switch is a plain on/off and the last write wins.
 */
const SendSettingsUpdateSchema = z.object({
  version: z.literal(0).optional(),
  is_send_enabled: z.boolean(),
}).strict();

/**
 * Contract SendSettings for one instance, as its config.yaml says now (ADR-0010). Per-conversation modes are not built
 * (ADR-0007 §4, §6): a conversation outside send.allowlist cannot be sent to, so both defaults read `blocked`.
 */
function sendSettingsJson(s: SendSettings, ctx: UiInstanceContext, problem: string | null): Record<string, unknown> {
  return {
    version: 0,
    source: "config",
    is_send_enabled: s.isEnabled,
    default_user_mode: "blocked",
    default_group_mode: "blocked",
    default_group_trigger: "mention_only",
    allowlist_count: s.allowlistCount,
    cli_command: ProductNameConfig.cliCommandForConfig("config send on|off", ctx.config),
    config: {
      is_dry_run: s.isDryRun, per_minute: s.perMinute, per_hour: s.perHour, upload_dirs: s.uploadDirs, config_file: s.configFile,
      is_allowlist_ignored: false,
    },
    config_problem: problem,
    updated_at: null,
    updated_by: null,
  };
}

/**
 * The send settings for the status card and `GET /send-settings`: config.yaml as it is now, or, when it cannot be read
 * (hand-edited and broken), the values this process read at start with the problem named. Writes are refused then.
 */
function describe(ctx: UiInstanceContext): Record<string, unknown> {
  try {
    return sendSettingsJson(GetSendSettingsUseCase.execute(ctx.config.source.path), ctx, null);
  } catch (err) {
    // any read error (broken file, wrong mode, a folder this process may not read): the card shows it, the page still loads
    const send = ctx.config.send;
    const atStart: SendSettings = {
      isEnabled: false, isDryRun: send.dryRun, perMinute: send.perMinute, perHour: send.perHour, allowlistCount: send.allowlist.length,
      uploadDirs: send.uploadDirs, configFile: ctx.config.source.path,
    };
    return sendSettingsJson(atStart, ctx, err instanceof Error ? err.message : String(err));
  }
}

/**
 * Gửi tin qua Zalo (ADR-0010): `GET /send-settings` and `PUT /send-settings`, which turns the send switch on or off by
 * writing `send.enabled` into the instance's config.yaml (comments kept, 0600). Every MCP server reads it at its next
 * write, so nothing restarts. The UI server's request checks (Host, Origin, Sec-Fetch-Site, JSON) guard the PUT like
 * every other write.
 */
function routes(): UiRoute[] {
  return [
    { method: "GET", path: "/send-settings", handle: (_req, ctx) => json(describe(ctx)) },
    {
      method: "PUT", path: "/send-settings", handle: (req, ctx) => {
        const body = parseBody(SendSettingsUpdateSchema, req.body);
        try {
          SetSendEnabledUseCase.execute(ctx.config.source.path, body.is_send_enabled, "owner_ui", ctx.log);
        } catch (err) {
          // a broken or loose file, or one the file system refuses (EACCES, EPERM): refused, not a server error
          const isFileError = err instanceof ConfigError || typeof (err as NodeJS.ErrnoException).code === "string";
          if (isFileError) throw new UiHttpError(409, "refused", `Không ghi được công tắc gửi tin: ${(err as Error).message}`);
          throw err;
        }
        return json(describe(ctx));
      },
    },
  ];
}

export const SendSettingsHttpHandler = { routes, describe } as const;
