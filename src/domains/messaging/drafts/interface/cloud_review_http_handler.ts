import { z } from "zod";
import { ConfigError } from "../../../../shared/config/app_config.ts";
import { UiHttpError, UiResponseService } from "../../../../shared/ui/ui_response_service.ts";
import type { UiInstanceContext, UiRoute } from "../../../../shared/ui/ui_route_model.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import { LinkCloudThreadUseCase, type CloudLinkState } from "../usecases/link_cloud_thread_usecase.ts";
import { SetCloudReviewEnabledUseCase } from "../usecases/set_cloud_review_enabled_usecase.ts";

const { json, parseBody } = UiResponseService;

/** PUT body (contract CloudReviewUpdate). */
const CloudReviewUpdateSchema = z.object({ is_enabled: z.boolean() }).strict();
/** POST …/link/confirm body (contract CloudLinkConfirm): the link the page showed, so a stale tab cannot confirm another. */
const CloudLinkConfirmSchema = z.object({ linked_at: z.number().int() }).strict();

/** Linking "Cloud của tôi" for the instance's account (the one logged in last), or null when it has none yet. */
function linker(ctx: UiInstanceContext): LinkCloudThreadUseCase | null {
  const account = ListAccountsUseCase.execute(ctx.db)[0];
  return account ? new LinkCloudThreadUseCase(ctx.db, account.id, ctx.now, ctx.log) : null;
}

/**
 * Contract CloudLink: the linked thread's name, never its id (the page has nothing to do with it). `foreign` = linked, but
 * someone other than the account wrote there since, so the daemon posts nothing until the owner undoes the link;
 * `confirming` = linked, waiting for the owner to confirm on the page that it is "Cloud của tôi" (nothing is posted before).
 */
function describeLink(state: CloudLinkState): Record<string, unknown> {
  if (state.kind === "linked") {
    const kind = state.foreignCount > 0 ? "foreign" : state.isConfirmed ? "linked" : "confirming";
    return { state: kind, line: kind === "confirming" ? state.line : null, linked_at: state.cloud.linkedAt, thread_name: state.name };
  }
  if (state.kind === "waiting") return { state: "waiting", line: state.line, linked_at: null, thread_name: null };
  return { state: "none", line: null, linked_at: null, thread_name: null };
}

/** `send.dry_run` as config.yaml says now, as the daemon reads it every round; unreadable counts as a dry run (fail closed). */
function isDryRunNow(ctx: UiInstanceContext): boolean {
  try {
    return ctx.config.send.dryRun || SetCloudReviewEnabledUseCase.isDryRun(ctx.config.source.path);
  } catch {
    return true;
  }
}

/**
 * Contract CloudReviewSettings: the switch as config.yaml says now (when the file cannot be read, off, as the daemon
 * reads it, with the problem named) and where linking "Cloud của tôi" stands.
 */
function describe(ctx: UiInstanceContext): Record<string, unknown> {
  const link = describeLink(linker(ctx)?.read() ?? { kind: "none" });
  const base = { is_dry_run: isDryRunNow(ctx), config_file: ctx.config.source.path, link };
  try {
    return { ...base, is_enabled: SetCloudReviewEnabledUseCase.read(ctx.config.source.path).isEnabled, config_problem: null };
  } catch (err) {
    return { ...base, is_enabled: false, config_problem: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Duyệt nháp trong "Cloud của tôi" (ADR-0007 §7.2): `GET /cloud-review` and `PUT /cloud-review`, which turns the Cloud
 * review on or off by writing `cloud_review.enabled` into the instance's config.yaml (comments kept, 0600). The daemon
 * reads it at its next tick, so nothing restarts. Turning it on opens a link code while "Cloud của tôi" is not linked,
 * so the page can show the line to type at once. `POST /cloud-review/link/confirm` is the owner saying the linked thread
 * is "Cloud của tôi" (nothing is posted there before). `DELETE /cloud-review/link` undoes the link ("Bỏ nối"): the pending
 * drafts lose their notices, and while the switch is on a new code opens at once. Guarded like every other write (Host,
 * Origin, Sec-Fetch-Site, JSON).
 */
function routes(): UiRoute[] {
  return [
    { method: "GET", path: "/cloud-review", handle: (_req, ctx) => json(describe(ctx)) },
    {
      method: "PUT", path: "/cloud-review", handle: (req, ctx) => {
        const body = parseBody(CloudReviewUpdateSchema, req.body);
        try {
          SetCloudReviewEnabledUseCase.execute(ctx.config.source.path, body.is_enabled, ctx.log);
          if (body.is_enabled) linker(ctx)?.request();
        } catch (err) {
          const isFileError = err instanceof ConfigError || typeof (err as NodeJS.ErrnoException).code === "string";
          if (isFileError) throw new UiHttpError(409, "refused", (err as Error).message);
          throw err;
        }
        return json(describe(ctx));
      },
    },
    {
      method: "POST", path: "/cloud-review/link/confirm", handle: (req, ctx) => {
        const body = parseBody(CloudLinkConfirmSchema, req.body);
        const link = linker(ctx);
        const state = link?.read();
        if (!link || state?.kind !== "linked") throw new UiHttpError(409, "refused", "chưa nối hội thoại nào để xác nhận");
        if (state.cloud.linkedAt !== body.linked_at) throw new UiHttpError(409, "refused", "hội thoại đã nối đã đổi từ lúc trang mở: tải lại trang rồi kiểm lại tên");
        if (state.foreignCount > 0) throw new UiHttpError(409, "refused", "có người khác nhắn trong hội thoại đã nối: bỏ nối rồi nối lại");
        // checked again in the update itself: a link made since the read above is not confirmed
        if (!link.confirm(body.linked_at)) throw new UiHttpError(409, "refused", "hội thoại đã nối đã đổi từ lúc trang mở: tải lại trang rồi kiểm lại tên");
        return json(describe(ctx));
      },
    },
    {
      method: "DELETE", path: "/cloud-review/link", handle: (_req, ctx) => {
        const link = linker(ctx);
        if (!link) throw new UiHttpError(409, "refused", "chưa có tài khoản Zalo đăng nhập ở phiên bản này");
        link.unlink();
        let isEnabled = false;
        try {
          isEnabled = SetCloudReviewEnabledUseCase.read(ctx.config.source.path).isEnabled;
        } catch {
          // an unreadable config.yaml: no new code; GET names the problem
        }
        if (isEnabled) link.request();
        return json(describe(ctx));
      },
    },
  ];
}

export const CloudReviewHttpHandler = { routes } as const;
