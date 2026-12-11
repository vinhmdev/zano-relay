import { z } from "zod";
import { SharedPacingAdapter } from "../../../../core/pacing/shared_pacing_adapter.ts";
import { ProductNameConfig } from "../../../../shared/config/product_name_config.ts";
import { UiHttpError, UiResponseService } from "../../../../shared/ui/ui_response_service.ts";
import type { UiInstanceContext, UiRoute } from "../../../../shared/ui/ui_route_model.ts";
import type { StoredMessage } from "../../messages/index.ts";
import { ExecuteOutboundActionUseCase } from "../../outbound/index.ts";
import { DraftConflictError, DraftNotFoundError, DraftRefusedError, DraftStaleError, type DraftStatus, type DraftView } from "../models/draft_model.ts";
import { DiscardDraftUseCase } from "../usecases/discard_draft_usecase.ts";
import { GetDraftUseCase } from "../usecases/get_draft_usecase.ts";
import { ListDraftsUseCase } from "../usecases/list_drafts_usecase.ts";
import { SendDraftUseCase } from "../usecases/send_draft_usecase.ts";

const { json, parseBody, intParam } = UiResponseService;

const STATUSES = ["pending", "approved", "sending", "sent", "failed", "discarded", "expired"] as const satisfies readonly DraftStatus[];

const ListQuery = z.object({
  view: z.enum(["open", "closed"]).default("open"),
  status: z.enum(STATUSES).optional(),
  cursor: z.string().regex(/^\d{1,15}$/).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
}).strict();

const SendBody = z.object({
  version: z.number().int().positive(),
  text: z.string().min(1).max(4000),
  confirm_stale: z.boolean().default(false),
}).strict();

const DiscardBody = z.object({
  version: z.number().int().positive(),
  reason: z.string().max(500).optional(),
}).strict();

/** Contract Draft. */
const describe = (v: DraftView): Record<string, unknown> => {
  const d = v.draft;
  return {
    id: d.id, version: d.version, status: d.status, conversation_id: d.conversationId, thread_type: d.threadType, target_label: d.targetLabel,
    text: d.text, original_text: d.originalText, mentions: d.mentions, quote_message_id: d.quoteMessageId, in_response_to_message_id: d.inResponseToMessageId,
    trigger_kind: d.triggerKind, reason: d.reason, client_label: d.clientLabel, newer_message_count: v.newerMessageCount,
    created_at: d.createdAt, expires_at: d.expiresAt, decided_at: d.decidedAt, decided_via: d.decidedVia, discard_reason: d.discardReason,
    discard_note: d.discardNote, short_code: d.shortCode, cloud_notice_status: d.cloudNoticeStatus, send_after: d.sendAfter, send_attempt_id: d.sendAttemptId,
  };
};

/** Contract DraftDetail.context_messages item. */
const describeContext = (m: StoredMessage): Record<string, unknown> => ({
  message_id: m.id, sender_name: m.senderName, is_self: m.isSelf, text: m.contentText, sent_at: m.sentAt,
});

/** The contract's errors for a draft action. */
function mapError(err: unknown): never {
  if (err instanceof DraftNotFoundError) throw new UiHttpError(404, "not_found", err.message);
  if (err instanceof DraftStaleError) throw new UiHttpError(409, "draft_stale", err.message);
  if (err instanceof DraftConflictError) throw new UiHttpError(409, "version_conflict", `Nháp đã đổi: ${err.message}. Tải lại danh sách.`);
  if (err instanceof DraftRefusedError) throw new UiHttpError(409, "refused", `Không gửi: ${err.message}.`);
  throw err;
}

/** The write pipeline every message goes through; the page's sends are origin owner_ui (ExecuteOutboundActionUseCase). */
const outboundOf = (ctx: UiInstanceContext): ExecuteOutboundActionUseCase => new ExecuteOutboundActionUseCase({
  // the send switch is the owner's gate on agents: an owner_ui send never reads it (ADR-0007 "Drafts, as built")
  db: ctx.db, send: ctx.config.send, configFile: ctx.config.source.path,
  turnOnHint: { page: ProductNameConfig.cliCommandForConfig("web", ctx.config), cli: ProductNameConfig.cliCommandForConfig("config send on", ctx.config) },
  maxFileBytes: ctx.config.media.maxBytes, log: ctx.log, now: ctx.now, zalo: ctx.zalo,
  pacer: (uid) => new SharedPacingAdapter(ctx.db, `zalo:${uid}`, ctx.config.pacing.minDelayMs),
  // the owner's approval does not read the agents' allowlist, and a draft is text only (no upload needs the listener)
  allowed: () => ({ zaloThreadIds: new Set<string>() }), listenerReady: () => false,
});

/**
 * Nháp (ADR-0007 §7.5): the owner's batch view of drafts. GET `/drafts` (open, oldest first; or closed, newest first),
 * GET `/drafts/{id}` with the messages around it, POST `/drafts/{id}/send` (optionally edited; origin owner_ui) and
 * POST `/drafts/{id}/discard`. Writes carry the version the page read: 409 version_conflict when it changed.
 */
function routes(): UiRoute[] {
  return [
    {
      method: "GET", path: "/drafts", handle: (req, ctx) => {
        const q = parseBody(ListQuery, Object.fromEntries(req.query.entries()));
        const views = new ListDraftsUseCase(ctx.db, ctx.now).execute({
          view: q.status ? null : q.view, statuses: q.status ? [q.status] : null, conversationId: null,
          afterId: q.cursor === undefined ? null : Number(q.cursor), limit: q.limit + 1,
        });
        const page = views.slice(0, q.limit);
        const last = page.at(-1);
        return json({ items: page.map(describe), next_cursor: views.length > q.limit && last ? String(last.draft.id) : null });
      },
    },
    {
      method: "GET", path: "/drafts/:draft_id", handle: (req, ctx) => {
        const id = intParam(req.params.draft_id, "nháp");
        const found = new GetDraftUseCase(ctx.db, ctx.now).execute(id);
        if (!found) throw new UiHttpError(404, "not_found", `Không có nháp ${id}`);
        return json({ ...describe(found.view), context_messages: found.contextMessages.map(describeContext) });
      },
    },
    {
      method: "POST", path: "/drafts/:draft_id/send", handle: async (req, ctx) => {
        const id = intParam(req.params.draft_id, "nháp");
        const body = parseBody(SendBody, req.body);
        if (!ctx.config.send.dryRun) {
          // log in before the draft is claimed: a missing or refused session leaves it pending instead of failed
          try {
            await ctx.zalo();
          } catch (err) {
            throw new UiHttpError(409, "refused", `Chưa gửi: không đăng nhập được Zalo (${(err as Error).message.replace(/\.\s*$/, "")}). Nháp vẫn chờ; đăng nhập ở mục Đăng nhập rồi gửi lại.`);
          }
        }
        try {
          const r = await new SendDraftUseCase(ctx.db, outboundOf(ctx), ctx.now).execute({ id, version: body.version, text: body.text, confirmStale: body.confirm_stale });
          return json({ draft: describe(new ListDraftsUseCase(ctx.db, ctx.now).view(r.draft)), status: r.status, reason: r.reason, send_attempt_id: r.sendAttemptId });
        } catch (err) {
          return mapError(err);
        }
      },
    },
    {
      method: "POST", path: "/drafts/:draft_id/discard", handle: (req, ctx) => {
        const id = intParam(req.params.draft_id, "nháp");
        const body = parseBody(DiscardBody, req.body);
        try {
          const draft = new DiscardDraftUseCase(ctx.db, ctx.now).execute(id, { who: "owner", version: body.version, note: body.reason?.trim() || null });
          return json(describe(new ListDraftsUseCase(ctx.db, ctx.now).view(draft)));
        } catch (err) {
          return mapError(err);
        }
      },
    },
  ];
}

export const DraftHttpHandler = { routes } as const;
