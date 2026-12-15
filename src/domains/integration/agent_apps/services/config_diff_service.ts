import { JsoncEditService, type JsonDocument } from "./jsonc_edit_service.ts";
import { ServerEntryService } from "./server_entry_service.ts";
import type { ServerEntry } from "../models/agent_app_model.ts";

const CONTEXT = 3;
/** Above this many line pairs the middle is shown as one block instead of being aligned line by line. */
const MAX_PAIRS = 4_000_000;
/** A file on very long lines (minified) is compared pretty-printed, or the diff would be the whole file on two lines. */
const MAX_LINE = 500;
const HIDDEN = JSON.stringify("…");

/** The file before or after a change; null = no such file. */
export interface DiffSide { text: string | null }

interface Lines { raw: string[]; shown: string[] }

/**
 * What a diff may show of one value: our own entry as it is, with tokens masked and extra env or header values hidden;
 * of every other server and setting only the keys.
 */
function shownValue(doc: JsonDocument, key: string, path: string[], value: unknown): string | null {
  const servers = (doc.value as Record<string, unknown> | null)?.[key] as Record<string, ServerEntry> | undefined;
  const name = path[1] ?? "";
  const entry = path[0] === key && servers && Object.hasOwn(servers, name) ? servers[name] : undefined;
  if (!entry || typeof entry !== "object" || !ServerEntryService.isOurName(name) || !ServerEntryService.isOurs(entry)) return HIDDEN;
  const bearer = typeof value === "string" ? /^Bearer (\S{12,})$/.exec(value)?.[1] : undefined;
  if (bearer !== undefined) return JSON.stringify(`Bearer ${ServerEntryService.maskToken(bearer)}`);
  if (path[2] === "headers" || (path[2] === "env" && path[3] !== "PATH")) return HIDDEN;
  return null;
}

function linesOf(side: DiffSide, isJsonc: boolean, key: string): Lines {
  if (side.text === null || side.text.trim() === "") return { raw: [], shown: [] };
  let text = side.text;
  let doc: JsonDocument;
  try {
    doc = JsoncEditService.parse(text, isJsonc);
    if (text.split("\n").some((line) => line.length > MAX_LINE)) {
      text = JSON.stringify(doc.value, null, 2);
      doc = JsoncEditService.parse(text, isJsonc);
    }
  } catch {
    // a broken file being restored: nothing in it can be told apart from a key, so only its size is said
    const raw = text.trimEnd().split(/\r?\n/);
    return { raw, shown: raw.map(() => "…") };
  }
  const masked = JsoncEditService.mask(text, doc, ({ path, value }) => shownValue(doc, key, path, value));
  const split = (s: string): string[] => s.trimEnd().split(/\r?\n/);
  return { raw: split(text), shown: split(masked) };
}

interface Step { sign: " " | "-" | "+"; line: string }

/** Longest common subsequence of two line lists, as diff steps. */
function align(before: Lines, after: Lines, from: number, beforeEnd: number, afterEnd: number): Step[] {
  const n = beforeEnd - from;
  const m = afterEnd - from;
  const removed = (): Step[] => before.shown.slice(from, beforeEnd).map((line) => ({ sign: "-", line }));
  const added = (): Step[] => after.shown.slice(from, afterEnd).map((line) => ({ sign: "+", line }));
  if (n === 0 || m === 0 || n * m > MAX_PAIRS) return [...removed(), ...added()];
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  const cell = (i: number, j: number): number => table[i * width + j] ?? 0;
  const isSame = (i: number, j: number): boolean => before.raw[from + i] === after.raw[from + j];
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) table[i * width + j] = isSame(i, j) ? cell(i + 1, j + 1) + 1 : Math.max(cell(i + 1, j), cell(i, j + 1));
  }
  const steps: Step[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && isSame(i, j)) {
      steps.push({ sign: " ", line: after.shown[from + j++] ?? "" });
      i++;
    } else if (i < n && (j === m || cell(i + 1, j) >= cell(i, j + 1))) steps.push({ sign: "-", line: before.shown[from + i++] ?? "" });
    else steps.push({ sign: "+", line: after.shown[from + j++] ?? "" });
  }
  return steps;
}

/** A unified diff of two versions of an app's file, tokens masked and other servers' values hidden; "" when equal. */
function unified(file: string, before: DiffSide, after: DiffSide, isJsonc: boolean, key: string): string {
  const a = linesOf(before, isJsonc, key);
  const b = linesOf(after, isJsonc, key);
  let start = 0;
  while (start < a.raw.length && start < b.raw.length && a.raw[start] === b.raw[start]) start++;
  let aEnd = a.raw.length;
  let bEnd = b.raw.length;
  while (aEnd > start && bEnd > start && a.raw[aEnd - 1] === b.raw[bEnd - 1]) {
    aEnd--;
    bEnd--;
  }
  if (start === aEnd && start === bEnd) return "";
  const steps: Step[] = [
    ...b.shown.slice(0, start).map((line): Step => ({ sign: " ", line })),
    ...align(a, b, start, aEnd, bEnd),
    ...b.shown.slice(bEnd).map((line): Step => ({ sign: " ", line })),
  ];
  const isNear = steps.map((_s, at) => steps.slice(Math.max(0, at - CONTEXT), at + CONTEXT + 1).some((s) => s.sign !== " "));
  const out = [`--- ${before.text === null ? "/dev/null" : file}`, `+++ ${file}`];
  let aLine = 1;
  let bLine = 1;
  for (let at = 0; at < steps.length;) {
    if (isNear[at] !== true) {
      aLine++;
      bLine++;
      at++;
      continue;
    }
    let end = at;
    while (end < steps.length && isNear[end] === true) end++;
    const hunk = steps.slice(at, end);
    const aCount = hunk.filter((s) => s.sign !== "+").length;
    const bCount = hunk.filter((s) => s.sign !== "-").length;
    out.push(`@@ -${aCount === 0 ? aLine - 1 : aLine},${aCount} +${bCount === 0 ? bLine - 1 : bLine},${bCount} @@`, ...hunk.map((s) => s.sign + s.line));
    aLine += aCount;
    bLine += bCount;
    at = end;
  }
  return out.join("\n");
}

export const ConfigDiffService = { unified } as const;
