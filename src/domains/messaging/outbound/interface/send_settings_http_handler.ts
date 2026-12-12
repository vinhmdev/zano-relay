import { z } from "zod";
import { ConfigError } from "../../../../shared/config/app_config.ts";
import { ProductNameConfig } from "../../../../shared/config/product_name_config.ts";
import { UiHttpError, UiResponseService } from "../../../../shared/ui/ui_response_service.ts";
import type { UiInstanceContext, UiRoute } from "../../../../shared/ui/ui_route_model.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import {
  GetSendPolicyDefaultUseCase, GROUP_TRIGGERS, SEND_MODES, SendPolicyConflictError, SendPolicyInvalidError, SetSendPolicyDefaultUseCase, type SendPolicyDefault,
} from "../../send_policies/index.ts";
import type { SendSettings } from "../models/send_settings_model.ts";
import { GetSendSettingsUseCase } from "../usecases/get_send_settings_usecase.ts";
import { ImportAllowlistUseCase } from "../usecases/import_allowlist_usecase.ts";
import { SetSendEnabledUseCase } from "../usecases/set_send_enabled_usecase.ts";

const { json, parseBody } = UiResponseService;

/**
 * PUT body (contract SendSettingsUpdate): the send switch (config.yaml, a plain on/off: the last write wins) and/or the
 * defaults for conversations without their own mode (database, with the `version` the page read).
 */
const SendSettingsUpdateSchema = z.object({
  version: z.number().int().nonnegative().optional(),
  is_send_enabled: z.boolean().optional(),
  default_user_mode: z.enum(SEND_MODES).optional(),
  default_group_mode: z.enum(SEND_MODES).optional(),
  default_group_trigger: z.enum(GROUP_TRIGGERS).optional(),
}).strict();

/** The instance's account's defaults row after the one-time import, or null before any login. */
function defaultsOf(ctx: UiInstanceContext): SendPolicyDefault | null {
  const account = ListAccountsUseCase.execute(ctx.db)[0];
  if (!account) return null;
  new ImportAllowlistUseCase(ctx.db, ctx.log, ctx.config.send.allowlist, ctx.now).execute(account.id);
  return GetSendPolicyDefaultUseCase.execute(ctx.db, account.id);
}

/**
 * Contract SendSettings for one instance: the send switch as its config.yaml says now (ADR-0010), and the defaults for
 * conversations without their own mode from the database (`source: database`; the built-in ones, version 0, before the
 * account exists).
 */
function sendSettingsJson(s: SendSettings, ctx: UiInstanceContext, problem: string | null): Record<string, unknown> {
  const d = defaultsOf(ctx);
  return {
    version: d?.version ?? 0,
    source: "database",
    is_send_enabled: s.isEnabled,
    default_user_mode: d?.userMode ?? "draft_only",
    default_group_mode: d?.groupMode ?? "draft_only",
    default_group_trigger: d?.groupTrigger ?? "mention_only",
    allowlist_count: s.allowlistCount,
    cli_command: ProductNameConfig.cliCommandForConfig("config send on|off", ctx.config),
    config: {
      is_dry_run: s.isDryRun, per_minute: s.perMinute, per_hour: s.perHour, upload_dirs: s.uploadDirs, config_file: s.configFile,
      is_allowlist_ignored: d !== null && ImportAllowlistUseCase.hash(s.allowlist) !== d.allowlistImportHash,
    },
    config_problem: problem,
    updated_at: d?.updatedAt ?? null,
    updated_by: d?.updatedBy ?? null,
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
      isEnabled: false, isDryRun: send.dryRun, perMinute: send.perMinute, perHour: send.perHour, allowlistCount: send.allowlist.length, allowlist: send.allowlist,
      uploadDirs: send.uploadDirs, configFile: ctx.config.source.path,
    };
    return sendSettingsJson(atStart, ctx, err instanceof Error ? err.message : String(err));
  }
}

/** The owner changes the defaults for conversations without their own mode (Quyền gửi), by the version the page read. */
function setDefaults(ctx: UiInstanceContext, body: z.infer<typeof SendSettingsUpdateSchema>): void {
  if (body.version === undefined) throw new UiHttpError(422, "invalid_request", "Yêu cầu không hợp lệ: version: bắt buộc khi đổi mặc định");
  const current = defaultsOf(ctx);
  if (!current) throw new UiHttpError(409, "refused", "Chưa đăng nhập tài khoản Zalo nào: chưa đặt được mặc định quyền gửi");
  try {
    new SetSendPolicyDefaultUseCase(ctx.db, ctx.now).execute({
      accountId: current.accountId, version: body.version, by: "owner_ui",
      userMode: body.default_user_mode ?? current.userMode, groupMode: body.default_group_mode ?? current.groupMode,
      groupTrigger: body.default_group_trigger ?? current.groupTrigger,
    });
  } catch (err) {
    if (err instanceof SendPolicyConflictError) throw new UiHttpError(409, "version_conflict", `Mặc định quyền gửi đã đổi ở nơi khác: ${err.message}.`);
    if (err instanceof SendPolicyInvalidError) throw new UiHttpError(409, "refused", err.message);
    throw err;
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
        const hasDefaults = body.default_user_mode !== undefined || body.default_group_mode !== undefined || body.default_group_trigger !== undefined;
        if (!hasDefaults && body.is_send_enabled === undefined) throw new UiHttpError(422, "invalid_request", "Yêu cầu không hợp lệ: không có gì để đổi");
        if (hasDefaults) setDefaults(ctx, body);
        if (body.is_send_enabled !== undefined) {
          try {
            SetSendEnabledUseCase.execute(ctx.config.source.path, body.is_send_enabled, "owner_ui", ctx.log);
          } catch (err) {
            // a broken or loose file, or one the file system refuses (EACCES, EPERM): refused, not a server error
            const isFileError = err instanceof ConfigError || typeof (err as NodeJS.ErrnoException).code === "string";
            if (isFileError) throw new UiHttpError(409, "refused", `Không ghi được công tắc gửi tin: ${(err as Error).message}`);
            throw err;
          }
        }
        return json(describe(ctx));
      },
    },
  ];
}

export const SendSettingsHttpHandler = { routes, describe } as const;
