import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpToolContext } from "../../../../shared/mcp/mcp_tool_context_model.ts";
import { READ_ONLY_TOOL, ToolResultService } from "../../../../shared/mcp/tool_result_service.ts";
import { CollectStatsUseCase } from "../usecases/collect_stats_usecase.ts";

const { ok, timestamp } = ToolResultService;
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** MCP tool get_stats. */
function register(server: McpServer, ctx: McpToolContext): void {
  server.registerTool("get_stats", {
    title: "Database statistics",
    description: "Thống kê dữ liệu đã lưu. Row counts per table, messages per source, the busiest conversations and the latest sync/listen runs.",
    inputSchema: { top: z.number().int().min(1).max(50).default(10).describe("how many busiest conversations") },
    annotations: READ_ONLY_TOOL,
  }, ({ top }) => {
    const s = CollectStatsUseCase.execute(ctx.db, top);
    return ok({
      schema_version: s.schemaVersion,
      counts: s.counts,
      messages_by_source: s.messagesBySource,
      top_conversations: s.topConversations.map((c) => ({
        conversation_id: num(c.id), thread_type: c.thread_type, zalo_thread_id: c.zalo_thread_id, name: c.title,
        messages: num(c.messages), last_message_at: timestamp(num(c.last_message_at)),
      })),
      last_runs: s.lastRuns.map((r) => ({
        run_id: num(r.id), command: r.command, status: r.status,
        started_at: timestamp(num(r.started_at)), finished_at: timestamp(num(r.finished_at)), error: r.error ?? null,
      })),
    });
  });
}

export const StatsToolHandler = { register } as const;
