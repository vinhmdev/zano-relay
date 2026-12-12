import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { TimeService } from "../../../../core/time/time_service.ts";
import type { McpToolContext } from "../../../../shared/mcp/mcp_tool_context_model.ts";
import { READ_ONLY_TOOL as READ_ONLY, ToolResultService } from "../../../../shared/mcp/tool_result_service.ts";
import { describeConversation, ResolveConversationUseCase } from "../../../messaging/conversations/index.ts";
import { describeMessage, GetMessageUseCase } from "../../../messaging/messages/index.ts";
import type { StoredAttachment } from "../../attachments/index.ts";
import type { MediaFile } from "../models/media_file_model.ts";
import { DownloadAttachmentUseCase, type DownloadOutcome } from "../usecases/download_attachment_usecase.ts";

const { ok, fail, timestamp, resolved, encodeCursor, decodeCursor } = ToolResultService;

/** Fetches from Zalo's CDN and writes into the local media dir (get_attachment too, on demand); a second call reuses the stored file. */
const DOWNLOAD = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

const KINDS = ["photo", "gif", "video", "voice", "file", "sticker", "link"] as const;
const DEFAULT_MAX_FILES = 20;
const MAX_FILES_LIMIT = 200;
const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;
const MAX_BYTES_LIMIT = 2 * 1024 * 1024 * 1024;


function describeFile(media: DownloadAttachmentUseCase, f: MediaFile): Record<string, unknown> {
  return { path: media.absolutePath(f), sha256: f.sha256, mime_type: f.mimeType, size_bytes: f.sizeBytes, downloaded_at: timestamp(f.downloadedAt) };
}

function describeAttachment(a: StoredAttachment, local: Record<string, unknown> | null): Record<string, unknown> {
  return {
    message_id: a.messageId, ordinal: a.ordinal, conversation_id: a.conversationId, sent_at: timestamp(a.sentAt), kind: a.kind,
    file_name: a.fileName, file_ext: a.fileExt, size_bytes: a.fileSize,
    ...(a.width && a.height ? { width: a.width, height: a.height } : {}),
    downloadable: DownloadAttachmentUseCase.downloadable(a),
    local_file: local,
  };
}

function useCase(ctx: McpToolContext): DownloadAttachmentUseCase {
  return new DownloadAttachmentUseCase(ctx.db, ctx.config.paths.mediaDir, {
    maxBytes: ctx.config.media.maxBytes, timeoutMs: ctx.config.media.downloadTimeoutMs, now: () => ctx.now(),
    allowedHosts: ctx.config.media.allowedHosts, ...(ctx.downloadPolicy ? { policy: ctx.downloadPolicy } : {}),
  });
}

/** An image small enough is returned to the agent as MCP image content; anything else only as a path. */
function imageContent(ctx: McpToolContext, media: DownloadAttachmentUseCase, f: MediaFile): CallToolResult["content"] {
  if (!DownloadAttachmentUseCase.isImage(f) || f.sizeBytes > ctx.config.media.inlineImageMaxBytes) return [];
  return [{ type: "image", data: media.bytes(f).toString("base64"), mimeType: f.mimeType }];
}

/** MCP tools list_attachments, get_attachment, download_media. */
function register(server: McpServer, ctx: McpToolContext): void {
  // conversations the owner hid from agents ("Ẩn khỏi agent") are treated as missing by every read
  const hidden = (): ReadonlySet<number> => ctx.hiddenConversationIds?.() ?? new Set<number>();
  server.registerTool("list_attachments", {
    title: "List attachments",
    description: "Liệt kê ảnh, tệp, video, ghi âm đã nhận/gửi. Lists stored attachments (newest first) of one conversation, one message "
      + "or everywhere, with whether a local copy was downloaded. Use download_media to fetch one.",
    inputSchema: {
      conversation: z.string().optional().describe("conversation_id, zalo_thread_id or name"),
      message: z.string().optional().describe("message_id, or Zalo msgId / cliMsgId"),
      kinds: z.array(z.enum(KINDS)).optional().describe("only these attachment kinds (default all)"),
      since: z.string().optional().describe("ISO date/time, epoch ms, or relative like 7d"),
      until: z.string().optional().describe("only attachments sent before this time (same formats)"),
      limit: z.number().int().min(1).max(200).default(50).describe("page size, 1–200 (default 50)"),
      cursor: z.string().optional().describe("next_cursor from the previous call of this tool with the same arguments; omit for the first page"),
    },
    annotations: READ_ONLY,
  }, (args) => {
    const { conversation, message, kinds, since, until, limit, cursor } = args;
    const scope = { tool: "list_attachments", args };
    let conversationId: number | null = null;
    let messageId: number | null = null;
    if (conversation) {
      const r = resolved(new ResolveConversationUseCase(ctx.db, hidden()).execute(conversation), "hội thoại", conversation, describeConversation);
      if ("error" in r) return r.error;
      conversationId = r.value.id;
    }
    if (message) {
      const r = resolved(new GetMessageUseCase(ctx.db, hidden()).execute(message), "tin nhắn", message, describeMessage);
      if ("error" in r) return r.error;
      messageId = r.value.id;
    }
    const offset = Number(decodeCursor(cursor, ["offset"], scope)?.offset ?? 0);
    const media = useCase(ctx);
    const rows = media.listAttachments({
      conversationId, messageId, kinds: kinds ?? null, since: since === undefined ? null : TimeService.parseTime(since),
      until: until === undefined ? null : TimeService.parseTime(until), limit: limit + 1, offset, hiddenConversationIds: [...hidden()],
    });
    return ok({
      attachments: rows.slice(0, limit).map((a) => {
        const f = media.stored(a.messageId, a.ordinal);
        return describeAttachment(a, f ? describeFile(media, f) : null);
      }),
      next_cursor: rows.length > limit ? encodeCursor({ offset: offset + limit }, scope) : null,
    });
  });

  server.registerTool("get_attachment", {
    title: "Get one attachment",
    description: "Xem một tệp đính kèm (tự tải về nếu chưa có). Returns an attachment's details and its local file (path, sha256); "
      + "when the file is not on disk yet it is downloaded first (same https-only, CDN-only, size-capped path as download_media) "
      + "unless `download` is false. An image up to the inline size cap is returned as image content.",
    inputSchema: {
      message: z.string().min(1).describe("message_id, or Zalo msgId / cliMsgId"),
      ordinal: z.number().int().min(0).default(0).describe("attachment ordinal within the message (0 = first)"),
      download: z.boolean().default(true).describe("download the file when it is not stored yet (default true); false = details only"),
    },
    annotations: DOWNLOAD,
  }, async ({ message, ordinal, download }) => {
    const r = resolved(new GetMessageUseCase(ctx.db, hidden()).execute(message), "tin nhắn", message, describeMessage);
    if ("error" in r) return r.error;
    const media = useCase(ctx);
    const a = media.getAttachment(r.value.id, ordinal);
    if (!a) return fail(`Tin nhắn ${r.value.id} không có tệp đính kèm #${ordinal}`, { not_found: true });
    let f = media.stored(a.messageId, a.ordinal);
    let downloadError: Record<string, unknown> | null = null;
    if (!f && download && DownloadAttachmentUseCase.downloadable(a)) {
      const o = await media.execute(a.messageId, a.ordinal);
      if (o.status === "failed") downloadError = { code: o.code, reason: o.reason };
      else f = o.file;
    }
    return ok({ attachment: describeAttachment(a, f ? describeFile(media, f) : null), ...(downloadError ? { download_error: downloadError } : {}) },
      f ? imageContent(ctx, media, f) : []);
  });

  server.registerTool("download_media", {
    title: "Download media",
    description: "Tải ảnh/tệp/video về máy. Downloads into the local media dir over https from Zalo's CDN only, each file size-capped: "
      + "either one message (`message`, optionally `ordinal`), or a conversation's attachments in a time range (`conversation` with "
      + "`since`/`until`, newest first) within `max_files` and a total `max_bytes` budget. Files are named by sha256 and stored once; "
      + "a repeat call reuses them (free against both budgets, so it moves on to older files). When a range run stops, pass its "
      + "`next_until` as `until` to continue. Images up to the inline cap are returned as image content.",
    inputSchema: {
      message: z.string().min(1).optional().describe("message_id, or Zalo msgId / cliMsgId (one message mode)"),
      ordinal: z.number().int().min(0).optional().describe("with message: one attachment ordinal; omit for every attachment of the message"),
      conversation: z.string().min(1).optional().describe("conversation_id, zalo_thread_id or name (range mode)"),
      since: z.string().optional().describe("range mode: only attachments sent at/after this time (ISO, epoch ms, or 7d)"),
      until: z.string().optional().describe("range mode: only attachments sent before this time (same formats)"),
      kinds: z.array(z.enum(["photo", "gif", "video", "voice", "file"])).optional().describe("range mode: only these kinds (default all files)"),
      max_files: z.number().int().min(1).max(MAX_FILES_LIMIT).default(DEFAULT_MAX_FILES).describe(`range mode: at most this many files (default ${DEFAULT_MAX_FILES})`),
      max_bytes: z.number().int().min(1).max(MAX_BYTES_LIMIT).default(DEFAULT_MAX_BYTES).describe(`range mode: total bytes to fetch in this call (default ${DEFAULT_MAX_BYTES}); stored files are free`),
    },
    annotations: DOWNLOAD,
  }, async ({ message, ordinal, conversation, since, until, kinds, max_files, max_bytes }) => {
    if ((message === undefined) === (conversation === undefined)) return fail("Cần đúng một trong hai: message (một tin) hoặc conversation (một khoảng thời gian)");
    if (message === undefined && ordinal !== undefined) return fail("ordinal chỉ dùng với message");
    let outcomes: DownloadOutcome[];
    let summary: Record<string, unknown>;
    const media = useCase(ctx);
    if (message !== undefined) {
      if (since !== undefined || until !== undefined || kinds !== undefined) return fail("since/until/kinds chỉ dùng với conversation");
      const r = resolved(new GetMessageUseCase(ctx.db, hidden()).execute(message), "tin nhắn", message, describeMessage);
      if ("error" in r) return r.error;
      outcomes = ordinal === undefined ? await media.executeAll(r.value.id) : [await media.execute(r.value.id, ordinal)];
      if (outcomes.length === 0) return fail(`Tin nhắn ${r.value.id} không có tệp nào tải được`, { not_found: true });
      summary = { message_id: r.value.id };
    } else {
      const c = resolved(new ResolveConversationUseCase(ctx.db, hidden()).execute(conversation as string), "hội thoại", conversation as string, describeConversation);
      if ("error" in c) return c.error;
      const from = since === undefined ? null : TimeService.parseTime(since);
      const to = until === undefined ? null : TimeService.parseTime(until);
      if (from !== null && to !== null && from >= to) return fail(`since (${since}) phải trước until (${until})`);
      const run = await media.executeRange({ conversationId: c.value.id, since: from, until: to, kinds: kinds ?? null, maxFiles: max_files, maxBytes: max_bytes });
      outcomes = run.outcomes;
      summary = {
        conversation: describeConversation(c.value), downloaded_bytes: run.downloadedBytes, cached_files: run.cachedFiles, stopped_by: run.stoppedBy,
        // continue with older files: call again with until = next_until
        next_until: run.nextUntil === null ? null : timestamp(run.nextUntil),
      };
      if (outcomes.length === 0) return ok({ ...summary, results: [] });
    }
    const images: CallToolResult["content"] = [];
    let inlineBudget = ctx.config.media.inlineImageMaxBytes;
    const results = outcomes.map((o) => {
      if (o.status === "failed") return { message_id: o.attachment?.messageId ?? null, ordinal: o.attachment?.ordinal ?? ordinal ?? null, status: "failed", code: o.code, reason: o.reason };
      if (o.file.sizeBytes <= inlineBudget) {
        const c = imageContent(ctx, media, o.file);
        if (c.length) inlineBudget -= o.file.sizeBytes;
        images.push(...c);
      }
      return { message_id: o.attachment.messageId, ordinal: o.attachment.ordinal, status: o.status, kind: o.attachment.kind, file: describeFile(media, o.file) };
    });
    const allFailed = results.every((x) => x.status === "failed");
    if (allFailed) return fail("Không tải được tệp", { ...summary, results });
    return ok({ ...summary, results }, images);
  });
}

export const MediaToolHandler = { register } as const;
