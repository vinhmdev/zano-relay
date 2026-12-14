import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { McpToolContext } from "../../../../shared/mcp/mcp_tool_context_model.ts";
import { READ_ONLY_TOOL as READ_ONLY, ToolResultService } from "../../../../shared/mcp/tool_result_service.ts";
import { ResolveGroupUseCase } from "../../groups/index.ts";
import type { StoredContact } from "../models/stored_contact_model.ts";
import { ListContactsUseCase } from "../usecases/list_contacts_usecase.ts";
import { ResolveContactUseCase } from "../usecases/resolve_contact_usecase.ts";

const { ok, resolved, timestamp, encodeCursor, decodeCursor } = ToolResultService;

/** Groups get_contact lists for one contact; group_count says how many there are in all. */
const MAX_CONTACT_GROUPS = 50;

/** How a contact looks in tool results (phone number only in get_contact). */
export function describeContact(c: StoredContact): Record<string, unknown> {
  return { contact_id: c.id, zalo_uid: c.zaloUid, name: c.name, is_friend: c.isFriend };
}

/** MCP tools list_contacts, get_contact. */
function register(server: McpServer, ctx: McpToolContext): void {
  server.registerTool("list_contacts", {
    title: "List contacts",
    description: "Liệt kê người liên hệ (bạn bè, thành viên nhóm, người đã nhắn). Lists the Zalo contacts this account knows, friends first. "
      + "`query` matches the display name, Zalo name or username, ignoring accents and case (\"dat\" finds \"Đạt\"). "
      + "Use get_contact for one person's details and groups. Paginate with next_cursor.",
    inputSchema: {
      query: z.string().max(200).optional().describe("filter by display name, Zalo name or username, accent- and case-insensitive"),
      friends_only: z.boolean().default(false).describe("only Zalo friends (default false)"),
      limit: z.number().int().min(1).max(200).default(50).describe("page size, 1–200 (default 50)"),
      cursor: z.string().optional().describe("next_cursor from the previous call of this tool with the same arguments; omit for the first page"),
    },
    annotations: READ_ONLY,
  }, (args) => {
    const { query, friends_only, limit, cursor } = args;
    const scope = { tool: "list_contacts", args };
    const offset = Number(decodeCursor(cursor, ["offset"], scope)?.offset ?? 0);
    const page = new ListContactsUseCase(ctx.db, ctx.approvalChannelUids?.()).execute({ query, friendsOnly: friends_only, limit, offset });
    return ok({ contacts: page.contacts.map(describeContact), next_cursor: page.nextOffset === null ? null : encodeCursor({ offset: page.nextOffset }, scope) });
  });

  server.registerTool("get_contact", {
    title: "Get a contact",
    description: "Xem thông tin một người liên hệ và các nhóm chung. Returns one contact: name (the display name: the alias the owner "
      + "set for them, else their Zalo name), zalo_name (their own profile name), username, phone number if known, friend/blocked, and "
      + `the groups they are an active member of with their role (up to ${MAX_CONTACT_GROUPS}; group_count is the total). `
      + "`contact` is a contact_id, a Zalo uid, or a name (accent/case-insensitive; an ambiguous name returns candidates). "
      + "To read their messages: get_messages with their name (1-1 chat), or list_messages_in_range / search_messages with `sender`.",
    inputSchema: { contact: z.string().min(1).describe("contact_id, zalo_uid or name") },
    annotations: READ_ONLY,
  }, ({ contact }) => {
    const r = resolved(new ResolveContactUseCase(ctx.db, ctx.approvalChannelUids?.()).execute(contact), "người liên hệ", contact, describeContact);
    if ("error" in r) return r.error;
    const c = r.value;
    // groups the owner hid from agents ("Ẩn khỏi agent") are neither listed nor counted
    const groups = new ResolveGroupUseCase(ctx.db).groupsOfContact(c.id, MAX_CONTACT_GROUPS, ctx.hiddenZaloThreadIds?.() ?? new Set<string>());
    return ok({
      contact: {
        ...describeContact(c), zalo_name: c.zaloName, username: c.username, phone_number: c.phoneNumber,
        is_blocked: c.isBlocked, known_from: c.source, updated_at: timestamp(c.updatedAt),
      },
      group_count: groups.total,
      groups: groups.groups.map(({ group: g, role }) => ({ group_id: g.id, zalo_group_id: g.zaloGroupId, name: g.name, role, is_member: g.isMember })),
    });
  });
}

export const ContactToolHandler = { register } as const;
