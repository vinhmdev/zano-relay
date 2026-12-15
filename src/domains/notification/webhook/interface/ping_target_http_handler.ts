import { z } from "zod";
import { UiHttpError, UiResponseService } from "../../../../shared/ui/ui_response_service.ts";
import type { UiErrorCode, UiInstanceContext, UiRoute } from "../../../../shared/ui/ui_route_model.ts";
import { PingTargetError, type PingTargetProblem } from "../models/ping_target_model.ts";
import { ManagePingTargetsUseCase } from "../usecases/manage_ping_targets_usecase.ts";
import { TestPingTargetUseCase } from "../usecases/test_ping_target_usecase.ts";

const { json, parseBody } = UiResponseService;

/** Later kinds of ping shown as disabled cards (ADR-0007 §8.2, §10). */
const UPCOMING_KINDS = ["claude_code_channel", "api_key_runner"] as const;

const kind = z.enum(["orca", "n8n", "custom"]);
const label = z.string().trim().min(1, "chưa đặt tên").max(60, "tên dài quá 60 ký tự");
const url = z.string().trim().min(1, "chưa có địa chỉ nhận").max(2048, "địa chỉ dài quá 2048 ký tự");
const events = z.array(z.enum(["zalo.messages", "zalo.session_lost"])).min(1, "chọn ít nhất một việc cần báo").transform((list) => [...new Set(list)]);

const CreateBody = z.object({
  kind, label, url, events: events.default(["zalo.messages", "zalo.session_lost"]), is_enabled: z.boolean().default(true),
}).strict();
const UpdateBody = z.object({
  version: z.number().int(), kind: kind.optional(), label: label.optional(), url: url.optional(), events: events.optional(), is_enabled: z.boolean().optional(),
}).strict();
const DeleteQuery = z.object({ version: z.coerce.number().int() }).strict();

const HTTP_ERRORS: Record<PingTargetProblem, [number, UiErrorCode]> = {
  not_found: [404, "not_found"], version_conflict: [409, "version_conflict"], invalid: [422, "invalid_request"], unreadable: [409, "unparseable_file"],
};

/** Run one use case call with its refusals as API errors. */
async function answer<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof PingTargetError) throw new UiHttpError(...HTTP_ERRORS[err.problem], err.message);
    throw err;
  }
}

const manage = (ctx: UiInstanceContext): ManagePingTargetsUseCase => new ManagePingTargetsUseCase(ctx.db, ctx.config.notify, ctx.now);

/**
 * Báo tin (ADR-0007 §10): the instance's webhook targets, kept in webhook_targets.json. A URL goes in and never comes
 * out: every answer masks it as `https://<host>/…<last 4>`.
 */
function routes(): UiRoute[] {
  return [
    {
      method: "GET", path: "/ping-targets", handle: (_req, ctx) => answer(() => {
        const { items, isImportPending } = manage(ctx).list();
        return json({ items: items.map((t) => ManagePingTargetsUseCase.describe(t)), upcoming_kinds: UPCOMING_KINDS, is_import_pending: isImportPending });
      }),
    },
    {
      method: "POST", path: "/ping-targets", handle: (req, ctx) => answer(() => {
        const { is_enabled: isEnabled, ...b } = parseBody(CreateBody, req.body);
        return json(ManagePingTargetsUseCase.describe(manage(ctx).add({ ...b, isEnabled })), 201);
      }),
    },
    {
      method: "PUT", path: "/ping-targets/:target_id", handle: (req, ctx) => answer(() => {
        const b = parseBody(UpdateBody, req.body);
        return json(ManagePingTargetsUseCase.describe(manage(ctx).update(req.params.target_id ?? "", b.version, {
          ...(b.kind ? { kind: b.kind } : {}), ...(b.label ? { label: b.label } : {}), ...(b.url ? { url: b.url } : {}),
          ...(b.events ? { events: b.events } : {}), ...(b.is_enabled === undefined ? {} : { isEnabled: b.is_enabled }),
        })));
      }),
    },
    {
      method: "DELETE", path: "/ping-targets/:target_id", handle: (req, ctx) => answer(() => {
        manage(ctx).remove(req.params.target_id ?? "", parseBody(DeleteQuery, Object.fromEntries(req.query.entries())).version);
        return { status: 204 };
      }),
    },
    {
      method: "POST", path: "/ping-targets/:target_id/test", handle: (req, ctx) => answer(async () =>
        json(ManagePingTargetsUseCase.describeTest(await TestPingTargetUseCase.execute(ctx.db, ctx.config.notify, ctx.config.instance.name, req.params.target_id ?? "", { now: ctx.now, signal: ctx.signal })))),
    },
  ];
}

export const PingTargetHttpHandler = { routes } as const;
