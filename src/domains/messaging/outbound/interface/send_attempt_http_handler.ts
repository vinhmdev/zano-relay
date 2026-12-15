import { z } from "zod";
import { UiResponseService } from "../../../../shared/ui/ui_response_service.ts";
import type { UiRoute } from "../../../../shared/ui/ui_route_model.ts";
import type { OutboundAction, SendAttempt, SendAttemptStatus, SendOrigin } from "../models/send_attempt_model.ts";
import { ListSendAttemptsUseCase } from "../usecases/list_send_attempts_usecase.ts";

const { json, parseBody } = UiResponseService;

const ACTIONS = ["send_message", "send_image", "send_file", "react_to_message", "undo_message", "mark_conversation_read"] as const satisfies readonly OutboundAction[];
const STATUSES = ["pending", "sent", "dry_run", "refused", "failed"] as const satisfies readonly SendAttemptStatus[];
const ORIGINS = ["mcp", "owner_ui", "owner_zalo", "system"] as const satisfies readonly SendOrigin[];

const ListQuery = z.object({
  action: z.enum(ACTIONS).optional(),
  status: z.enum(STATUSES).optional(),
  origin: z.enum(ORIGINS).optional(),
  conversation_id: z.coerce.number().int().positive().optional(),
  cursor: z.string().regex(/^\d{1,15}$/).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
}).strict();

/** Contract SendAttempt. `request` was redacted when the attempt was stored (no file bytes, no token). */
const describe = (a: SendAttempt): Record<string, unknown> => ({
  id: a.id, action: a.action, status: a.status, origin: a.origin, conversation_id: a.conversationId, thread_type: a.threadType,
  target_label: a.targetLabel, draft_id: a.draftId, reason: a.reason, request: JSON.parse(a.requestJson) as unknown,
  created_at: a.createdAt, finished_at: a.finishedAt,
});

/** Nhật ký gửi (ADR-0007 §12 item 6): `GET /send-attempts`, newest first, by action, status, origin or conversation. */
function routes(): UiRoute[] {
  return [
    {
      method: "GET", path: "/send-attempts", handle: (req, ctx) => {
        const q = parseBody(ListQuery, Object.fromEntries(req.query.entries()));
        const page = ListSendAttemptsUseCase.execute(ctx.db, {
          action: q.action ?? null, status: q.status ?? null, origin: q.origin ?? null, conversationId: q.conversation_id ?? null,
        }, q.cursor === undefined ? null : Number(q.cursor), q.limit);
        return json({ items: page.attempts.map(describe), next_cursor: page.nextBeforeId === null ? null : String(page.nextBeforeId) });
      },
    },
  ];
}

export const SendAttemptHttpHandler = { routes } as const;
