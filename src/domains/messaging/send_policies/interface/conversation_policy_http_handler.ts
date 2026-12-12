import { z } from "zod";
import { UiHttpError, UiResponseService } from "../../../../shared/ui/ui_response_service.ts";
import type { UiInstanceContext, UiRoute } from "../../../../shared/ui/ui_route_model.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import type { ConversationPolicyKey } from "../models/conversation_policy_model.ts";
import type { SendPolicyChange } from "../models/send_policy_change_model.ts";
import { GROUP_TRIGGERS, SEND_MODES, SendPolicyConflictError, SendPolicyInvalidError } from "../models/send_policy_model.ts";
import { GetSendPolicyUseCase } from "../usecases/get_send_policy_usecase.ts";
import { ListConversationPoliciesUseCase, type ConversationPolicyView } from "../usecases/list_conversation_policies_usecase.ts";
import { ListSendPolicyChangesUseCase } from "../usecases/list_send_policy_changes_usecase.ts";
import { SetConversationPolicyUseCase } from "../usecases/set_conversation_policy_usecase.ts";

const { json, parseBody, intParam } = UiResponseService;

/** What bootstrap adds around these routes: steps owned by features this one must not import. */
export interface ConversationPolicyHooks {
  /** the one-time import of `send.allowlist` (messaging/outbound), before policies are read */
  ensureImported(ctx: UiInstanceContext): void;
  /** after a conversation is set to Chặn: discard its pending drafts (messaging/drafts); returns how many */
  onBlocked(ctx: UiInstanceContext, key: ConversationPolicyKey): number;
}

const ListQuery = z.object({
  query: z.string().max(100).optional(),
  thread_type: z.enum(["user", "group"]).optional(),
  mode: z.enum(SEND_MODES).optional(),
  is_explicit: z.enum(["true", "false"]).optional(),
  is_hidden_from_mcp: z.enum(["true", "false"]).optional(),
  cursor: z.string().regex(/^\d{1,9}$/).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
}).strict();

const PolicyBody = z.object({
  version: z.number().int().positive().nullable(),
  mode: z.enum(SEND_MODES).nullable().optional(),
  group_trigger: z.enum(GROUP_TRIGGERS).nullable().optional(),
  is_hidden_from_mcp: z.boolean().optional(),
}).strict();

const ChangesQuery = z.object({
  cursor: z.string().regex(/^\d{1,15}$/).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
}).strict();

/** Contract ConversationPolicyRow. */
function describeRow(v: ConversationPolicyView): Record<string, unknown> {
  const { conversation: c, policy: p } = v;
  return {
    conversation_id: c.id, thread_type: c.threadType, zalo_thread_id: c.zaloThreadId, name: c.name, last_message_at: c.lastMessageAt,
    mode: p.mode, group_trigger: p.groupTrigger, is_explicit: p.isExplicitMode, is_trigger_explicit: p.isExplicitTrigger,
    is_hidden_from_mcp: p.isHiddenFromMcp, version: v.version,
    // agents never write to the owner's own "Cloud của tôi", whatever its mode (ADR-0007 §6 step 3)
    is_owner_cloud: v.isOwnerCloud,
  };
}

/** Contract PolicyChange. */
const describeChange = (c: SendPolicyChange): Record<string, unknown> => ({
  id: c.id, subject: c.subject, thread_type: c.threadType, zalo_thread_id: c.zaloThreadId, target_label: c.targetLabel,
  before: c.before, after: c.after, changed_by: c.changedBy, changed_at: c.changedAt,
});

/** The conversation of a route, with its policy; 404 when there is none. */
function conversationOf(ctx: UiInstanceContext, raw: string | undefined): ConversationPolicyView {
  const id = intParam(raw, "hội thoại");
  const v = new ListConversationPoliciesUseCase(ctx.db).get(id);
  if (!v) throw new UiHttpError(404, "not_found", `Không có hội thoại ${id}`);
  return v;
}

const keyOf = (v: ConversationPolicyView): ConversationPolicyKey =>
  ({ accountId: v.conversation.accountId, threadType: v.conversation.threadType, zaloThreadId: v.conversation.zaloThreadId });

function mapError(err: unknown): never {
  if (err instanceof SendPolicyConflictError) throw new UiHttpError(409, "version_conflict", `Quyền gửi đã đổi ở nơi khác: ${err.message}.`);
  if (err instanceof SendPolicyInvalidError) throw new UiHttpError(422, "invalid_request", `Yêu cầu không hợp lệ: ${err.message}.`);
  throw err;
}

/**
 * Quyền gửi (ADR-0007 §12 item 5): `GET /conversations` (every conversation with its effective mode, trigger and "Ẩn khỏi
 * agent", newest activity first), `PUT /conversations/{id}/policy` (set mode, trigger, hidden; `version` of the row the
 * page read, null when it had none), `DELETE /conversations/{id}/policy?version=` (back to the defaults, shown again to
 * agents) and `GET /policy-changes` (the history). Writes are guarded by the server's request checks like every write.
 */
function routes(hooks: ConversationPolicyHooks): UiRoute[] {
  const set = (ctx: UiInstanceContext, c: ConversationPolicyView, change: Parameters<SetConversationPolicyUseCase["execute"]>[0]["change"], version: number | null) => {
    hooks.ensureImported(ctx);
    let discarded = 0;
    try {
      const r = new SetConversationPolicyUseCase(ctx.db, ctx.now).execute({ key: keyOf(c), targetLabel: c.conversation.name, change, version, by: "owner_ui" });
      if (r.isChanged && new GetSendPolicyUseCase(ctx.db).execute(keyOf(c)).mode === "blocked") discarded = hooks.onBlocked(ctx, keyOf(c));
    } catch (err) {
      mapError(err);
    }
    ctx.log.info(`Quyền gửi: hội thoại ${c.conversation.id} ("${c.conversation.name}") đổi trên trang cấu hình${discarded ? `, bỏ ${discarded} nháp đang chờ` : ""}`);
    const now = new ListConversationPoliciesUseCase(ctx.db).get(c.conversation.id) ?? c;
    return { ...describeRow(now), discarded_draft_count: discarded };
  };
  return [
    {
      method: "GET", path: "/conversations", handle: (req, ctx) => {
        const q = parseBody(ListQuery, Object.fromEntries(req.query.entries()));
        hooks.ensureImported(ctx);
        const rows = new ListConversationPoliciesUseCase(ctx.db).execute({
          ...(q.thread_type ? { threadType: q.thread_type } : {}), ...(q.query ? { query: q.query } : {}), ...(q.mode ? { mode: q.mode } : {}),
          ...(q.is_explicit ? { isExplicit: q.is_explicit === "true" } : {}), ...(q.is_hidden_from_mcp ? { isHiddenFromMcp: q.is_hidden_from_mcp === "true" } : {}),
        });
        const offset = q.cursor === undefined ? 0 : Number(q.cursor);
        const page = rows.slice(offset, offset + q.limit);
        return json({
          items: page.map(describeRow),
          total: rows.length,
          next_cursor: offset + q.limit < rows.length ? String(offset + q.limit) : null,
        });
      },
    },
    {
      method: "PUT", path: "/conversations/:conversation_id/policy", handle: (req, ctx) => {
        const c = conversationOf(ctx, req.params.conversation_id);
        const body = parseBody(PolicyBody, req.body);
        if (body.mode === undefined && body.group_trigger === undefined && body.is_hidden_from_mcp === undefined) {
          throw new UiHttpError(422, "invalid_request", "Yêu cầu không hợp lệ: cần ít nhất một trong mode, group_trigger, is_hidden_from_mcp");
        }
        return json(set(ctx, c, {
          ...(body.mode !== undefined ? { mode: body.mode } : {}),
          ...(body.group_trigger !== undefined ? { groupTrigger: body.group_trigger } : {}),
          ...(body.is_hidden_from_mcp !== undefined ? { isHiddenFromMcp: body.is_hidden_from_mcp } : {}),
        }, body.version));
      },
    },
    {
      method: "DELETE", path: "/conversations/:conversation_id/policy", handle: (req, ctx) => {
        const c = conversationOf(ctx, req.params.conversation_id);
        const version = intParam(req.query.get("version") ?? undefined, "phiên bản");
        set(ctx, c, { mode: null, groupTrigger: null, isHiddenFromMcp: false }, version);
        return { status: 204 };
      },
    },
    {
      method: "GET", path: "/policy-changes", handle: (req, ctx) => {
        const q = parseBody(ChangesQuery, Object.fromEntries(req.query.entries()));
        const accountId = ListAccountsUseCase.execute(ctx.db)[0]?.id;
        if (accountId === undefined) return json({ items: [], next_cursor: null });
        const page = ListSendPolicyChangesUseCase.execute(ctx.db, accountId, q.limit, q.cursor === undefined ? null : Number(q.cursor));
        return json({ items: page.changes.map(describeChange), next_cursor: page.nextBeforeId === null ? null : String(page.nextBeforeId) });
      },
    },
  ];
}

export const ConversationPolicyHttpHandler = { routes } as const;
