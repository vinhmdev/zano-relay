import type { Db } from "../../../../core/database/database_adapter.ts";
import { ConversationRepository } from "../../conversations/index.ts";
import { MessageRepository } from "../../messages/index.ts";
import type { ExportRequest } from "../models/export_request_model.ts";
import { ExportRenderService } from "../services/export_render_service.ts";

function execute(db: Db, req: ExportRequest): { content: string; count: number; conversationId: number } {
  const conv = new ConversationRepository(db).findConversation(req.conversation);
  if (!conv) throw new Error(`Không tìm thấy hội thoại "${req.conversation}" (dùng id nội bộ từ \`stats\` hoặc zalo_thread_id).`);
  const rows = new MessageRepository(db).listConversationMessages(Number(conv.id), req.from, req.to);
  return { content: ExportRenderService.renderExport(conv, rows, req.format), count: rows.length, conversationId: Number(conv.id) };
}

export const ExportConversationUseCase = { execute } as const;
