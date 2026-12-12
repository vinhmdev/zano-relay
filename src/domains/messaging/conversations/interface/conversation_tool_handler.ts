import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpToolContext } from "../../../../shared/mcp/mcp_tool_context_model.ts";
import { READ_ONLY_TOOL as READ_ONLY, ToolResultService } from "../../../../shared/mcp/tool_result_service.ts";
import { ListConversationsUseCase } from "../usecases/list_conversations_usecase.ts";
import type { Conversation } from "../models/conversation_model.ts";

const { ok, timestamp, encodeCursor, decodeCursor } = ToolResultService;

/** How a conversation looks in every tool result. */
export function describeConversation(c: Conversation): Record<string, unknown> {
  return {
    conversation_id: c.id,
    thread_type: c.threadType,
    zalo_thread_id: c.zaloThreadId,
    name: c.name,
    last_message_at: timestamp(c.lastMessageAt),
  };
}

/** MCP tool list_conversations. */
function register(server: McpServer, ctx: McpToolContext): void {
  // conversations the owner hid from agents ("Ẩn khỏi agent") are treated as missing by every read
  const hidden = (): ReadonlySet<number> => ctx.hiddenConversationIds?.() ?? new Set<number>();
  server.registerTool("list_conversations", {
    title: "List conversations",
    description: "Liệt kê hội thoại (1-1 và nhóm) đã lưu, mới hoạt động nhất trước. Lists stored Zalo conversations, most recent activity first. "
      + "`query` filters by name ignoring accents and case (\"nguyen van a\" matches \"Nguyễn Văn A\"). "
      + "Each has conversation_id, thread_type (user = a person, group), name, last_message_at, and the owner's send_mode for it "
      + "(auto_send = you may send; draft_only = use create_draft; blocked = no writes or drafts) with group_trigger for groups "
      + "(mention_only = act only on messages tagging the owner; needs_answer = without a tag only drafts). The archive keeps no read/unread "
      + "state. Use conversation_id (or the name) in get_messages to read one; list_active_conversations gives message counts in a time "
      + "range. Paginate with next_cursor.",
    inputSchema: {
      query: z.string().max(200).optional().describe("name filter, accent/case-insensitive"),
      thread_type: z.enum(["user", "group"]).optional().describe("user = 1-1, group = group chat"),
      limit: z.number().int().min(1).max(100).default(20).describe("page size, 1–100 (default 20)"),
      cursor: z.string().optional().describe("next_cursor from the previous page"),
    },
    annotations: READ_ONLY,
  }, (args) => {
    const { query, thread_type, limit, cursor } = args;
    const scope = { tool: "list_conversations", args };
    const pos = decodeCursor(cursor, [], scope);
    const page = new ListConversationsUseCase(ctx.db, hidden()).execute({
      query,
      threadType: thread_type,
      limit,
      after: pos && "id" in pos ? { lastMessageAt: Number(pos.lastMessageAt), id: Number(pos.id) } : null,
      offset: pos && "offset" in pos ? Number(pos.offset) : 0,
    });
    const withPolicy = (c: Conversation): Record<string, unknown> => {
      const p = ctx.sendPolicyOf?.(c);
      return { ...describeConversation(c), ...(p ? { send_mode: p.sendMode, ...(c.threadType === "group" ? { group_trigger: p.groupTrigger } : {}) } : {}) };
    };
    return ok({ conversations: page.conversations.map(withPolicy), next_cursor: page.next ? encodeCursor(page.next, scope) : null });
  });
}

export const ConversationToolHandler = { register } as const;
