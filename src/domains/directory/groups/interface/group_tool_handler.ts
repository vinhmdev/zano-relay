import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpToolContext } from "../../../../shared/mcp/mcp_tool_context_model.ts";
import { READ_ONLY_TOOL as READ_ONLY, ToolResultService } from "../../../../shared/mcp/tool_result_service.ts";
import type { Resolution } from "../../../../shared/lookup/resolution_model.ts";
import type { StoredGroup } from "../models/stored_group_model.ts";
import { ResolveGroupUseCase } from "../usecases/resolve_group_usecase.ts";

const { ok, resolved, encodeCursor, decodeCursor } = ToolResultService;

function describeGroup(g: StoredGroup): Record<string, unknown> {
  return { group_id: g.id, zalo_group_id: g.zaloGroupId, name: g.name, total_member: g.totalMember, is_member: g.isMember };
}

/** A lookup without the groups hidden from agents: one left is found, none is not found. */
function visibleOnly(r: Resolution<StoredGroup>, hidden: ReadonlySet<string>): Resolution<StoredGroup> {
  const left = (r.status === "found" ? [r.value] : r.status === "ambiguous" ? r.candidates : []).filter((g) => !hidden.has(g.zaloGroupId));
  if (left.length === 0) return { status: "not_found" };
  if (left.length === 1 && left[0]) return { status: "found", value: left[0] };
  return { status: "ambiguous", candidates: left };
}

/** MCP tools list_groups, get_group_members. */
function register(server: McpServer, ctx: McpToolContext): void {
  // a group the owner hid from agents ("Ẩn khỏi agent") is not listed and not found
  const hidden = (): ReadonlySet<string> => ctx.hiddenZaloThreadIds?.() ?? new Set<string>();
  server.registerTool("list_groups", {
    title: "List groups",
    description: "Liệt kê nhóm Zalo. Lists the Zalo groups this account knows (groups it is still in first): group_id, name, "
      + "total_member, is_member (false once the account left). Use get_group_members for one group's description and members. "
      + "`query` filters by name ignoring accents and case. Paginate with next_cursor.",
    inputSchema: {
      query: z.string().max(200).optional().describe("filter by name, accent- and case-insensitive"),
      limit: z.number().int().min(1).max(200).default(50).describe("page size, 1–200 (default 50)"),
      cursor: z.string().optional().describe("next_cursor from the previous call of this tool with the same arguments; omit for the first page"),
    },
    annotations: READ_ONLY,
  }, (args) => {
    const { query, limit, cursor } = args;
    const scope = { tool: "list_groups", args };
    const offset = Number(decodeCursor(cursor, ["offset"], scope)?.offset ?? 0);
    const page = new ResolveGroupUseCase(ctx.db).list({ query, limit, offset });
    const isHidden = hidden();
    return ok({ groups: page.groups.filter((g) => !isHidden.has(g.zaloGroupId)).map(describeGroup), next_cursor: page.nextOffset === null ? null : encodeCursor({ offset: page.nextOffset }, scope) });
  });

  server.registerTool("get_group_members", {
    title: "Get group members",
    description: "Xem thông tin và thành viên của một nhóm. Returns the group (name, description, total_member, whether the account "
      + "is still in it) and its members with their role (owner, admin, member). "
      + "`group` is a group_id, a Zalo group id or a name (accent/case-insensitive; an ambiguous name returns candidates). "
      + "To read the group's messages: get_messages with the group name.",
    inputSchema: {
      group: z.string().min(1).describe("group_id, zalo_group_id or name"),
      include_former: z.boolean().default(false).describe("also list members who left"),
      limit: z.number().int().min(1).max(500).default(100).describe("page size, 1–500 (default 100)"),
      cursor: z.string().optional().describe("next_cursor from the previous call of this tool with the same arguments; omit for the first page"),
    },
    annotations: READ_ONLY,
  }, (args) => {
    const { group, include_former, limit, cursor } = args;
    const scope = { tool: "get_group_members", args };
    const usecase = new ResolveGroupUseCase(ctx.db);
    const r = resolved(visibleOnly(usecase.execute(group), hidden()), "nhóm", group, describeGroup);
    if ("error" in r) return r.error;
    const offset = Number(decodeCursor(cursor, ["offset"], scope)?.offset ?? 0);
    const rows = usecase.members(r.value.id, { activeOnly: !include_former, limit: limit + 1, offset });
    return ok({
      group: { ...describeGroup(r.value), description: r.value.description },
      members: rows.slice(0, limit).map((m) => ({ contact_id: m.contactId, zalo_uid: m.zaloUid, name: m.name, role: m.role, active: m.isActive })),
      next_cursor: rows.length > limit ? encodeCursor({ offset: offset + limit }, scope) : null,
    });
  });
}

export const GroupToolHandler = { register } as const;
