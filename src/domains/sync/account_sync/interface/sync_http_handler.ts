import { z } from "zod";
import { SharedPacingAdapter } from "../../../../core/pacing/shared_pacing_adapter.ts";
import { SYNC_SCOPES, type SyncScope } from "../../../../shared/config/app_config.ts";
import { UiHttpError, UiResponseService } from "../../../../shared/ui/ui_response_service.ts";
import type { UiInstanceContext, UiRoute } from "../../../../shared/ui/ui_route_model.ts";
import type { ZaloClient } from "../../../../shared/zalo/zalo_client_model.ts";
import { AccountSyncBusyError } from "../models/account_sync_summary_model.ts";
import { GetSyncStatusUseCase, type SyncRunView } from "../usecases/get_sync_status_usecase.ts";
import { SyncNowUseCase } from "../usecases/sync_now_usecase.ts";

const { json, parseBody, intParam } = UiResponseService;

const StartSync = z.object({
  scope: z.enum(["all", "contacts", "groups"]).default("all"),
  max_pages_per_group: z.number().int().min(1).max(50).default(5),
}).strict();

const SCOPES: Record<"all" | "contacts" | "groups", readonly SyncScope[]> = {
  all: SYNC_SCOPES, contacts: ["contacts"], groups: ["groups", "group_history"],
};

/**
 * A refused "Đồng bộ ngay": a sync running in this `web` process was started by this page, so the message
 * names the page instead of "another sync (pid <this page's pid>)" (QA df55bfe #3).
 */
function busyMessage(err: AccountSyncBusyError, pid = process.pid): string {
  const busy = err.busy;
  if (!busy || busy.pid !== pid) return err.message;
  return busy.phoneSync
    ? `Trang này đang kéo lịch sử từ điện thoại (lần #${busy.id}), chờ xong rồi đồng bộ.`
    : `Đồng bộ ngay trên trang này đang chạy (lần #${busy.id}), chờ xong.`;
}

/** Contract SyncRun (snake_case). */
const describeRun = (r: SyncRunView): Record<string, unknown> => ({
  id: r.id, kind: r.kind, status: r.status, started_at: r.startedAt, finished_at: r.finishedAt, summary: r.summary ?? {}, reason: r.reason,
  phone_sync: r.phoneSync, phone_since_ms: r.phoneSinceMs,
});

/** The instance's Zalo client with the saved session; a missing or rejected session is 409 `refused` with the CLI's advice. */
async function clientOf(ctx: UiInstanceContext): Promise<ZaloClient> {
  try {
    return await ctx.zalo();
  } catch (err) {
    throw new UiHttpError(409, "refused", `Chưa vào được Zalo bằng phiên đã lưu: ${(err as Error).message} Đăng nhập lại ở màn Đăng nhập.`);
  }
}

/**
 * Đồng bộ (ADR-0007 §5): GET `/sync` (periodic sync settings, recent runs, counts), POST `/sync-runs` (sync now over
 * HTTP in the UI process, exclusive per account through `sync_runs`, answered 202 as soon as the run row exists) and
 * GET `/sync-runs/{id}` to poll it. Ctrl+C stops a run at its next Zalo call; the next run resumes from the checkpoints.
 */
function routes(): UiRoute[] {
  return [
    {
      method: "GET", path: "/sync", handle: (_req, ctx) => {
        const o = GetSyncStatusUseCase.overview(ctx.db);
        return json({
          periodic_sync: { is_enabled: ctx.config.sync.enabled, interval_minutes: ctx.config.sync.intervalMs / 60_000, scopes: ctx.config.sync.scopes, runs_in: "daemon" },
          recent_runs: o.recentRuns.map(describeRun),
          last_sync_finished_at: o.lastSyncFinishedAt,
          conversation_count: o.conversationCount,
          message_count: o.messageCount,
        });
      },
    },
    {
      method: "POST", path: "/sync-runs", handle: async (req, ctx) => {
        const body = parseBody(StartSync, req.body);
        // taken before connecting: a Đăng xuất while the client logs in must stop this sync too
        const signal = ctx.sessionSignal();
        const client = await clientOf(ctx);
        if (signal.aborted) throw new UiHttpError(409, "refused", "Đã đăng xuất trong lúc kết nối Zalo: không đồng bộ.");
        let started!: (runId: number) => void;
        const runId = new Promise<number>((resolve) => { started = resolve; });
        const run = new SyncNowUseCase({
          db: ctx.db, client, log: ctx.log, pacer: new SharedPacingAdapter(ctx.db, `zalo:${client.ownId}`, ctx.config.pacing.minDelayMs),
          delayMs: ctx.config.pacing.minDelayMs, maxPagesPerGroup: body.max_pages_per_group, ownsListener: false, signal, onRunStarted: started,
        }).execute({ kind: "scopes", scopes: SCOPES[body.scope] });
        const first = await Promise.race([runId.then((id) => ({ id })), run.then(() => null, (err: unknown) => ({ err }))]);
        if (first && "err" in first) {
          const err = first.err as Error;
          if (err instanceof AccountSyncBusyError) throw new UiHttpError(409, "busy", busyMessage(err));
          throw new UiHttpError(409, "refused", err.message);
        }
        ctx.track(run.catch((err: unknown) => ctx.log.warn(`Đồng bộ từ giao diện cấu hình dừng: ${(err as Error).message}`)));
        const id = first ? first.id : await runId;
        const view = GetSyncStatusUseCase.run(ctx.db, id);
        return json(view ? describeRun(view) : { id, status: "running" }, 202);
      },
    },
    {
      method: "GET", path: "/sync-runs/:run_id", handle: (req, ctx) => {
        const id = intParam(req.params.run_id, "lượt đồng bộ");
        const view = GetSyncStatusUseCase.run(ctx.db, id);
        if (!view) throw new UiHttpError(404, "not_found", `Không có lượt đồng bộ ${id}`);
        return json(describeRun(view));
      },
    },
  ];
}

export const SyncHttpHandler = { routes } as const;
