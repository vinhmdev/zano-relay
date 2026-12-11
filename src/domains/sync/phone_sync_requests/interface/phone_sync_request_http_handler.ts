import { z } from "zod";
import { SharedPacingAdapter } from "../../../../core/pacing/shared_pacing_adapter.ts";
import { TimeService } from "../../../../core/time/time_service.ts";
import { UiHttpError, UiResponseService } from "../../../../shared/ui/ui_response_service.ts";
import type { UiInstanceContext, UiRoute } from "../../../../shared/ui/ui_route_model.ts";
import { SyncNowUseCase, type PhoneSyncProgress } from "../../account_sync/index.ts";
import { PhoneSyncNoAccountError, PhoneSyncRequestBusyError, type PhoneSyncRequest } from "../models/phone_sync_request_model.ts";
import { GetPhoneSyncRequestUseCase } from "../usecases/get_phone_sync_request_usecase.ts";
import { RequestPhoneSyncUseCase } from "../usecases/request_phone_sync_usecase.ts";

const { json, parseBody, intParam } = UiResponseService;

/** `since` as the contract says (ADR-0009): any TimeService.parseSince form, `all` included; checked below. */
const StartPhoneSync = z.object({ since: z.string().min(1).max(40).default("7d") }).strict();

/** Contract PhoneSyncProgress. */
const describeProgress = (p: PhoneSyncProgress): Record<string, unknown> => ({
  stage: p.stage, phone_status: p.phoneStatus, conversations_total: p.conversationsTotal, conversations_received: p.conversationsReceived,
  messages_received: p.messagesReceived, id_lookups: p.idLookups, updated_at: p.updatedAt,
});

/** Contract PhoneSyncRequest. */
const describe = (r: PhoneSyncRequest): Record<string, unknown> => ({
  id: r.id, status: r.status, run_by: r.runBy, since_ms: r.sinceMs, requested_at: r.requestedAt, started_at: r.startedAt,
  finished_at: r.finishedAt, progress: r.progress === null ? null : describeProgress(r.progress), result: r.result, reason: r.reason,
  run_id: r.runId,
});

/**
 * A phone sync in the UI process (no daemon on the lease): it takes the lease for its own temporary listener.
 * `signal` is the session's, taken when the owner asked: a Đăng xuất while the client still logs in stops it too.
 */
async function runHere(
  ctx: UiInstanceContext, sinceMs: number, signal: AbortSignal, onPhoneProgress: (progress: PhoneSyncProgress) => void, onRunStarted: (runId: number) => void,
): Promise<Record<string, unknown>> {
  const client = await ctx.zalo();
  if (signal.aborted) throw new Error("Đã đăng xuất trong lúc kết nối Zalo: không kéo lịch sử từ điện thoại.");
  const s = await new SyncNowUseCase({
    db: ctx.db, client, log: ctx.log, pacer: new SharedPacingAdapter(ctx.db, `zalo:${client.ownId}`, ctx.config.pacing.minDelayMs),
    delayMs: ctx.config.pacing.minDelayMs, maxPagesPerGroup: 1, ownsListener: false, mayTakeListener: true, signal, onPhoneProgress, onRunStarted,
  }).execute({ kind: "phone", since: sinceMs });
  if (s.errors.length > 0 && s.phoneConversations === 0) throw new Error(s.errors.join("; "));
  return {
    // conversations whose id Zalo could not resolve are counted apart, as the CLI does (QA df55bfe #6)
    phone_conversations: s.phoneConversations, phone_unresolved: s.phoneUnresolved, messages_new: s.ingest.messagesInserted, messages_updated: s.ingest.messagesUpdated,
    api_calls: s.apiCalls, errors: s.errors,
  };
}

/**
 * Kéo lịch sử từ điện thoại (ADR-0007 §5): POST `/phone-sync-requests` queues it for the daemon (which holds the
 * listener) or, when no process holds the listener, runs it here after taking the lease; GET `/phone-sync-requests/{id}`
 * to poll. The owner must tap confirm on the phone.
 */
function routes(): UiRoute[] {
  return [
    {
      method: "POST", path: "/phone-sync-requests", handle: (req, ctx) => {
        const { since } = parseBody(StartPhoneSync, req.body);
        let sinceMs: number;
        try {
          sinceMs = TimeService.parseSince(since, ctx.now());
        } catch (err) {
          throw new UiHttpError(422, "invalid_request", `since: ${(err as Error).message}`);
        }
        const signal = ctx.sessionSignal();
        try {
          const { request, work } = new RequestPhoneSyncUseCase(ctx.db, ctx.log, { now: ctx.now, runHere: (ms, onProgress, onRunStarted) => runHere(ctx, ms, signal, onProgress, onRunStarted) }).execute(sinceMs);
          if (work) ctx.track(work);
          return json(describe(request), 202);
        } catch (err) {
          if (err instanceof PhoneSyncRequestBusyError) throw new UiHttpError(409, "busy", err.message);
          if (err instanceof PhoneSyncNoAccountError) throw new UiHttpError(409, "refused", err.message);
          throw err;
        }
      },
    },
    {
      // a reloaded page or a second tab resumes the running sync from this (ADR-0009); failed ones are listed with their reason
      method: "GET", path: "/phone-sync-requests", handle: (_req, ctx) => {
        const { open, recentFailed } = GetPhoneSyncRequestUseCase.list(ctx.db, { now: ctx.now });
        return json({ open_request: open ? describe(open) : null, recent_requests: recentFailed.map(describe) });
      },
    },
    {
      method: "GET", path: "/phone-sync-requests/:request_id", handle: (req, ctx) => {
        const id = intParam(req.params.request_id, "yêu cầu");
        const r = GetPhoneSyncRequestUseCase.execute(ctx.db, id, { now: ctx.now });
        if (!r) throw new UiHttpError(404, "not_found", `Không có yêu cầu đồng bộ từ điện thoại ${id}`);
        return json(describe(r));
      },
    },
  ];
}

export const PhoneSyncRequestHttpHandler = { routes } as const;
