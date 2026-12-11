import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { TimeService } from "../../../../core/time/time_service.ts";
import type { McpToolContext } from "../../../../shared/mcp/mcp_tool_context_model.ts";
import { READ_ONLY_TOOL as READ_ONLY, ToolResultService } from "../../../../shared/mcp/tool_result_service.ts";
import { describeConversation, ResolveConversationUseCase, type Conversation } from "../../conversations/index.ts";
import type { StoredMessage } from "../models/stored_message_model.ts";
import { GetMessageUseCase } from "../usecases/get_message_usecase.ts";
import { ListMessagesUseCase } from "../usecases/list_messages_usecase.ts";
import { ListActiveConversationsUseCase } from "../usecases/list_active_conversations_usecase.ts";
import { ListMessagesInRangeUseCase } from "../usecases/list_messages_in_range_usecase.ts";
import { SearchMessagesUseCase } from "../usecases/search_messages_usecase.ts";

const { ok, fail, timestamp, resolved, encodeCursor, decodeCursor } = ToolResultService;

/** How a message looks in every tool result. */
export function describeMessage(m: StoredMessage): Record<string, unknown> {
  return {
    message_id: m.id,
    conversation_id: m.conversationId,
    msg_id: m.msgId,
    sender: { zalo_uid: m.senderZaloUid, name: m.senderName, is_self: m.isSelf },
    kind: m.kind,
    msg_type: m.msgType,
    text: m.contentText,
    ...(m.quote ? { quote: { msg_id: m.quote.msgId, text: m.quote.text, message_id: m.replyToMessageId } } : {}),
    ...(m.mentions.length ? { mentions: m.mentions.map((x) => ({ zalo_uid: x.zaloUid, name: x.name, is_all: x.isAll })) } : {}),
    sent_at: timestamp(m.sentAt),
    ...(m.isUndone ? { undone: true, undone_at: timestamp(m.undoneAt) } : {}),
    ...(m.attachments.length ? { attachments: m.attachments.map((a) => ({ ordinal: a.ordinal, kind: a.kind, file_name: a.fileName, size_bytes: a.fileSize, has_url: a.hasUrl })) } : {}),
    ...(m.reactions.length ? { reactions: m.reactions.map((r) => ({ icon: r.icon, by_zalo_uid: r.byZaloUid })) } : {}),
    source: m.source,
  };
}

const timeArg = (label: string, v: string | undefined): number | null => {
  if (v === undefined) return null;
  try {
    return TimeService.parseTime(v);
  } catch (err) {
    throw new Error(`${label}: ${(err as Error).message}`, { cause: err });
  }
};

/** The conversation fields every message of list_messages_in_range carries. */
function describeMessageConversation(c: Conversation): Record<string, unknown> {
  return { conversation_id: c.id, thread_type: c.threadType, zalo_thread_id: c.zaloThreadId, title: c.name, is_title_fallback: c.name === c.zaloThreadId };
}

const RANGE_SINCE = "start of the range, inclusive: ISO 8601 with offset (2026-12-10T00:00:00+07:00), a date (local midnight), epoch ms, or relative like 24h, 7d";
const RANGE_UNTIL = "end of the range, exclusive (same formats); default now";

/** [since, until) from the tool arguments, or the error to return. */
function readRange(since: string, until: string | undefined, now: number): { since: number; until: number } | { error: CallToolResult } {
  let from: number;
  let to: number;
  try {
    from = TimeService.parseTime(since, now);
    to = until === undefined ? now : TimeService.parseTime(until, now);
  } catch (err) {
    return { error: fail(`since/until: ${(err as Error).message}`) };
  }
  if (from >= to) return { error: fail(`since (${since}) phải trước until (${until ?? "bây giờ"})`) };
  return { since: from, until: to };
}

/** MCP tools get_messages, get_message, search_messages, list_messages_in_range, list_active_conversations. */
function register(server: McpServer, ctx: McpToolContext): void {
  server.registerTool("list_messages_in_range", {
    title: "List messages in a time range (all conversations)",
    description: "Đọc tin nhắn của mọi hội thoại trong một khoảng thời gian (vd. để tóm tắt trong ngày). Lists stored messages sent in "
      + "[since, until) across ALL conversations (1-1 and groups), or one `conversation`, oldest first by default. Reads the local archive "
      + "only: never contacts Zalo, never downloads media. Each message carries its conversation (id, thread_type user/group, title), "
      + "sender (name, zalo_uid, is_self), sent_at, kind and raw msg_type, text, quote, mentions and attachment metadata (kind, file name, "
      + "size, has_url). Messages without text (e.g. msg_type sync:36) are returned with text null, not dropped. Covers only what is stored: "
      + "check get_archive_coverage for how fresh the archive is. Paginate with next_cursor.",
    inputSchema: {
      since: z.string().min(1).describe(RANGE_SINCE),
      until: z.string().optional().describe(RANGE_UNTIL),
      conversation: z.string().optional().describe("only this conversation: conversation_id, zalo_thread_id or name (accent/case-insensitive)"),
      thread_type: z.enum(["user", "group"]).optional().describe("only 1-1 (user) or only group conversations"),
      order: z.enum(["oldest", "newest"]).default("oldest").describe("oldest = chronological (default), newest = most recent first"),
      include_undone: z.boolean().default(true).describe("include messages the sender recalled (thu hồi), marked undone: true"),
      limit: z.number().int().min(1).max(500).default(100).describe("page size, 1–500 (default 100)"),
      cursor: z.string().optional().describe("next_cursor from the previous call of this tool with the same arguments; omit for the first page"),
    },
    annotations: READ_ONLY,
  }, (args) => {
    const { since, until, conversation, thread_type, order, include_undone, limit, cursor } = args;
    const scope = { tool: "list_messages_in_range", args };
    const range = readRange(since, until, ctx.now());
    if ("error" in range) return range.error;
    let conversationId: number | null = null;
    if (conversation) {
      const r = resolved(new ResolveConversationUseCase(ctx.db).execute(conversation, thread_type), "hội thoại", conversation, describeConversation);
      if ("error" in r) return r.error;
      conversationId = r.value.id;
    }
    const pos = decodeCursor(cursor, ["sentAt", "id"], scope);
    // a relative or omitted bound moves with the clock: the first page fixes it, so later pages read the same range
    const fixed = pos && typeof pos.since === "number" && typeof pos.until === "number" ? { since: pos.since, until: pos.until } : range;
    const page = new ListMessagesInRangeUseCase(ctx.db).execute({
      ...fixed, conversationId, threadType: thread_type ?? null, order, includeUndone: include_undone, limit,
      after: pos ? { sentAt: Number(pos.sentAt), id: Number(pos.id) } : null,
    });
    return ok({
      since: timestamp(fixed.since),
      until: timestamp(fixed.until),
      messages: page.messages.map((m) => {
        const c = page.conversations.get(m.conversationId);
        return { ...describeMessage(m), conversation: c ? describeMessageConversation(c) : { conversation_id: m.conversationId } };
      }),
      next_cursor: page.next ? encodeCursor({ ...page.next, since: fixed.since, until: fixed.until }, scope) : null,
    });
  });

  server.registerTool("list_active_conversations", {
    title: "Conversations active in a time range",
    description: "Liệt kê hội thoại có tin nhắn trong một khoảng thời gian. Lists conversations with at least one stored message sent in "
      + "[since, until), most recently active first: conversation_id, thread_type (user/group), title, message_count, own_message_count "
      + "(sent by the account), first and last message time. Reads the local archive only. Paginate with next_cursor.",
    inputSchema: {
      since: z.string().min(1).describe(RANGE_SINCE),
      until: z.string().optional().describe(RANGE_UNTIL),
      thread_type: z.enum(["user", "group"]).optional().describe("only 1-1 (user) or only group conversations"),
      limit: z.number().int().min(1).max(200).default(50).describe("page size, 1–200 (default 50)"),
      cursor: z.string().optional().describe("next_cursor from the previous call of this tool with the same arguments; omit for the first page"),
    },
    annotations: READ_ONLY,
  }, (args) => {
    const { since, until, thread_type, limit, cursor } = args;
    const scope = { tool: "list_active_conversations", args };
    const range = readRange(since, until, ctx.now());
    if ("error" in range) return range.error;
    const pos = decodeCursor(cursor, ["offset", "since", "until"], scope);
    const fixed = pos ? { since: Number(pos.since), until: Number(pos.until) } : range;
    const offset = Number(pos?.offset ?? 0);
    const all = ListActiveConversationsUseCase.execute(ctx.db, fixed.since, fixed.until, thread_type ?? null);
    return ok({
      since: timestamp(fixed.since),
      until: timestamp(fixed.until),
      conversation_count: all.length,
      message_count: all.reduce((n, x) => n + x.activity.messageCount, 0),
      conversations: all.slice(offset, offset + limit).map(({ activity: a, conversation: c }) => {
        return {
          ...(c ? describeMessageConversation(c) : { conversation_id: a.conversationId }),
          message_count: a.messageCount,
          own_message_count: a.ownMessageCount,
          first_message_at: timestamp(a.firstMessageAt),
          last_message_at: timestamp(a.lastMessageAt),
        };
      }),
      next_cursor: all.length > offset + limit ? encodeCursor({ offset: offset + limit, since: fixed.since, until: fixed.until }, scope) : null,
    });
  });

  server.registerTool("get_messages", {
    title: "Get messages of a conversation",
    description: "Đọc tin nhắn của một hội thoại. Reads a conversation's messages as a transcript (oldest → newest within a page), "
      + "starting from the newest; next_cursor walks back to older messages. `conversation` is a conversation_id, a Zalo thread id "
      + "or a name (accent/case-insensitive; an ambiguous name returns candidates). Undone (recalled / thu hồi) messages are marked undone.",
    inputSchema: {
      conversation: z.string().min(1).describe("conversation_id, zalo_thread_id or name"),
      limit: z.number().int().min(1).max(200).default(50).describe("page size, 1–200 (default 50)"),
      since: z.string().optional().describe("only messages at/after this time: ISO date/time, epoch ms, or relative like 7d, 12h"),
      until: z.string().optional().describe("only messages before this time (same formats)"),
      include_undone: z.boolean().default(true).describe("include messages the sender recalled (thu hồi)"),
      cursor: z.string().optional().describe("next_cursor from the previous page"),
    },
    annotations: READ_ONLY,
  }, (args) => {
    const { conversation, limit, since, until, include_undone, cursor } = args;
    const scope = { tool: "get_messages", args };
    const r = resolved(new ResolveConversationUseCase(ctx.db).execute(conversation), "hội thoại", conversation, describeConversation);
    if ("error" in r) return r.error;
    const from = timeArg("since", since);
    const to = timeArg("until", until);
    // QA D7: an empty or inverted window is a caller mistake, not "no messages"
    if (from !== null && to !== null && from >= to) return fail(`since (${since}) phải trước until (${until})`);
    const pos = decodeCursor(cursor, ["sentAt", "id"], scope);
    const page = new ListMessagesUseCase(ctx.db).execute(r.value.id, {
      limit, since: from, until: to, includeUndone: include_undone,
      before: pos ? { sentAt: Number(pos.sentAt), id: Number(pos.id) } : null,
    });
    return ok({
      conversation: describeConversation(r.value),
      messages: page.messages.map(describeMessage),
      next_cursor: page.older ? encodeCursor(page.older, scope) : null,
    });
  });

  server.registerTool("get_message", {
    title: "Get one message",
    description: "Xem chi tiết một tin nhắn. Returns one message with its quote, attachments (use ordinal with get_attachment) and reactions. "
      + "`message` is a message_id from another tool, or a Zalo msgId / cliMsgId.",
    inputSchema: { message: z.string().min(1).describe("message_id, or Zalo msgId / cliMsgId") },
    annotations: READ_ONLY,
  }, ({ message }) => {
    const r = resolved(new GetMessageUseCase(ctx.db).execute(message), "tin nhắn", message, describeMessage);
    if ("error" in r) return r.error;
    return ok({ message: describeMessage(r.value) });
  });

  server.registerTool("search_messages", {
    title: "Search messages",
    description: "Tìm tin nhắn theo nội dung (tìm kiếm toàn văn, không cần gõ dấu). Full-text search over stored message text, "
      + "accent-insensitive (\"da nang\" finds \"Đà Nẵng\"). Optional `conversation` (id, Zalo id or name) narrows the search. "
      + "Best matches first; paginate with next_cursor.",
    inputSchema: {
      query: z.string().min(1).max(500).describe("text to find in message content, accent- and case-insensitive"),
      conversation: z.string().optional().describe("conversation_id, zalo_thread_id or name"),
      limit: z.number().int().min(1).max(100).default(20).describe("page size, 1–100 (default 20)"),
      include_undone: z.boolean().default(true).describe("also return messages the sender recalled (thu hồi), marked undone: true (default true)"),
      cursor: z.string().optional().describe("next_cursor from the previous call of this tool with the same arguments; omit for the first page"),
    },
    annotations: READ_ONLY,
  }, (args) => {
    const { query, conversation, limit, include_undone, cursor } = args;
    const scope = { tool: "search_messages", args };
    let conversationId: number | null = null;
    if (conversation) {
      const r = resolved(new ResolveConversationUseCase(ctx.db).execute(conversation), "hội thoại", conversation, describeConversation);
      if ("error" in r) return r.error;
      conversationId = r.value.id;
    }
    const offset = Number(decodeCursor(cursor, ["offset"], scope)?.offset ?? 0);
    const rows = SearchMessagesUseCase.execute(ctx.db, query, limit + 1, include_undone, { offset, conversationId });
    if (rows.length === 0 && offset === 0 && !/[\p{L}\p{N}]/u.test(query)) return fail("query phải chứa chữ hoặc số");
    const page = rows.slice(0, limit);
    return ok({
      results: page.map((m) => ({
        message_id: Number(m.id),
        conversation_id: Number(m.conversation_id),
        conversation: m.conversation,
        thread_type: m.thread_type,
        sender: { zalo_uid: m.sender_zalo_uid ?? null, name: m.sender, is_self: Number(m.is_self) === 1 },
        kind: m.kind,
        text: m.content_text,
        sent_at: timestamp(Number(m.sent_at)),
        ...(Number(m.is_undone) === 1 ? { undone: true } : {}),
      })),
      next_cursor: rows.length > limit ? encodeCursor({ offset: offset + limit }, scope) : null,
    });
  });
}

export const MessageToolHandler = { register } as const;
