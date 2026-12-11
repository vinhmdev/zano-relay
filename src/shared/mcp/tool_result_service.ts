import { createHash } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Resolution } from "../lookup/resolution_model.ts";

/** Timestamp as returned by every tool: ISO 8601 with the machine's UTC offset, plus epoch ms. */
export interface ToolTimestamp {
  iso: string;
  epoch_ms: number;
}

const pad = (n: number, w = 2): string => String(Math.trunc(Math.abs(n))).padStart(w, "0");

function timestamp(ms: number | null | undefined): ToolTimestamp | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const iso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    + `.${pad(d.getMilliseconds(), 3)}${sign}${pad(off / 60)}:${pad(off % 60)}`;
  return { iso, epoch_ms: ms };
}

/** Compact JSON text for the model plus the same object as structuredContent for clients that use it. */
function ok(data: Record<string, unknown>, extra: CallToolResult["content"] = []): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }, ...extra], structuredContent: data };
}

function fail(message: string, data: Record<string, unknown> = {}): CallToolResult {
  const body = { error: message, ...data };
  return { isError: true, content: [{ type: "text", text: JSON.stringify(body) }], structuredContent: body };
}

/**
 * Unwrap a Resolution or produce the error result: not found, or ambiguous with the candidates
 * (rendered by `describe`) so the agent can ask again with an exact id.
 */
function resolved<T>(r: Resolution<T>, what: string, ref: string, describe: (t: T) => Record<string, unknown>): { value: T } | { error: CallToolResult } {
  if (r.status === "found") return { value: r.value };
  if (r.status === "ambiguous") {
    return { error: fail(`"${ref}" khớp nhiều ${what}; gọi lại với id chính xác`, { ambiguous: true, candidates: r.candidates.map(describe) }) };
  }
  return { error: fail(`Không tìm thấy ${what} "${ref}"`, { not_found: true }) };
}

const CURSOR_PREFIX = "pz1.";
/** Arguments that may change between pages without changing the query. */
const PAGE_ARGS = new Set(["cursor", "limit"]);

/** The tool and the query arguments a cursor belongs to (QA D5). */
export interface CursorScope {
  tool: string;
  args: Record<string, unknown>;
}

function scopeKey(scope: CursorScope): string {
  const args = Object.entries(scope.args).filter(([k, v]) => !PAGE_ARGS.has(k) && v !== undefined).sort(([a], [b]) => a.localeCompare(b));
  return createHash("sha256").update(JSON.stringify([scope.tool, args])).digest("base64url").slice(0, 16);
}

/**
 * Opaque pagination cursor: callers must treat it as a token and pass it back unchanged, to the
 * same tool with the same query. It carries a hash of the tool and its query arguments, so a
 * cursor from another tool or another query is rejected instead of silently paging the wrong list.
 */
function encodeCursor(position: Record<string, string | number>, scope: CursorScope): string {
  return CURSOR_PREFIX + Buffer.from(JSON.stringify({ ...position, s: scopeKey(scope) })).toString("base64url");
}

function decodeCursor(cursor: string | undefined, keys: readonly string[], scope: CursorScope): Record<string, string | number> | null {
  if (cursor === undefined || cursor === "") return null;
  let rec: Record<string, unknown>;
  try {
    if (!cursor.startsWith(CURSOR_PREFIX)) throw new Error("prefix");
    const v = JSON.parse(Buffer.from(cursor.slice(CURSOR_PREFIX.length), "base64url").toString("utf8")) as unknown;
    if (!v || typeof v !== "object") throw new Error("shape");
    rec = v as Record<string, unknown>;
    for (const k of keys) if (typeof rec[k] !== "number" && typeof rec[k] !== "string") throw new Error(k);
  } catch {
    throw new InvalidCursorError();
  }
  if (rec.s !== scopeKey(scope)) throw new InvalidCursorError(`cursor này thuộc lời gọi khác (tool hoặc điều kiện lọc khác ${scope.tool}); gọi lại không có cursor`);
  const position = { ...rec };
  delete position.s;
  return position as Record<string, string | number>;
}

/** Annotations of every tool that only reads the local archive. */
export const READ_ONLY_TOOL = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

class InvalidCursorError extends Error {
  override name = "InvalidCursorError";
  constructor(message = "cursor không hợp lệ: hãy dùng nguyên giá trị next_cursor của lần gọi trước") {
    super(message);
  }
}

/** Shapes every MCP tool result the same way (compact JSON + structuredContent, timestamps, cursors). */
export const ToolResultService = { timestamp, ok, fail, resolved, encodeCursor, decodeCursor } as const;
