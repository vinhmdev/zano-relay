import { TimeService } from "../../../../core/time/time_service.ts";
import { ValueTextService } from "../../../../core/text/value_text_service.ts";
import type { MessageTranscriptRow } from "../../messages/index.ts";
import type { ExportFormat } from "../models/export_request_model.ts";

const iso = TimeService.iso;
const asText = ValueTextService.asText;

const parseArr = (s: string | null): Array<Record<string, unknown>> => {
  if (!s) return [];
  const v = JSON.parse(s) as unknown;
  return Array.isArray(v) ? (v as Array<Record<string, unknown>>) : [];
};

/**
 * One CSV field. Text that a spreadsheet would run as a formula (starts with = + - @, tab or
 * CR; OWASP "CSV injection") gets a leading apostrophe. Numbers are written as-is.
 */
function csvCell(v: unknown): string {
  let s = asText(v) ?? "";
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** UTF-8 byte order mark: lets Excel open the file as UTF-8 so Vietnamese text is not garbled. */
const BOM = "\uFEFF";

function renderExport(meta: Record<string, unknown>, rows: MessageTranscriptRow[], format: ExportFormat): string {
  const items = rows.map((r) => ({
    id: r.id,
    msg_id: r.msg_id,
    sent_at: iso(r.sent_at),
    sent_at_ms: r.sent_at,
    sender_uid: r.sender_zalo_uid,
    sender_name: r.sender_name,
    is_self: r.is_self === 1,
    kind: r.kind,
    msg_type: r.msg_type,
    text: r.content_text,
    quote_text: r.quote_text,
    is_undone: r.is_undone === 1,
    attachments: parseArr(r.attachments),
    reactions: parseArr(r.reactions),
  }));
  if (format === "json") return JSON.stringify({ conversation: meta, count: items.length, messages: items }, null, 2) + "\n";
  if (format === "csv") {
    const header = ["id", "msg_id", "sent_at", "sender_uid", "sender_name", "is_self", "kind", "text", "quote_text", "is_undone", "attachment_urls", "reactions"];
    const lines = [BOM + header.join(",")];
    for (const i of items) {
      lines.push([
        i.id, i.msg_id, i.sent_at, i.sender_uid, i.sender_name, i.is_self ? 1 : 0, i.kind, i.text, i.quote_text, i.is_undone ? 1 : 0,
        i.attachments.map((a) => asText(a.url ?? a.name) ?? "").filter(Boolean).join(" "),
        i.reactions.map((x) => asText(x.icon) ?? "").filter(Boolean).join(" "),
      ].map(csvCell).join(","));
    }
    return lines.join("\n") + "\n";
  }
  const title = asText(meta.display_title ?? meta.title ?? meta.zalo_thread_id) ?? "conversation";
  const out = [`# ${title}`, "", `- Loại: ${asText(meta.thread_type) ?? "?"} · Zalo id: ${asText(meta.zalo_thread_id) ?? "?"} · ${items.length} tin`, ""];
  for (const i of items) {
    const who = i.is_self ? "Tôi" : (i.sender_name ?? i.sender_uid ?? "?");
    let body = i.text ?? `[${i.kind}]`;
    if (i.is_undone) body = `~~${body}~~ _(đã thu hồi)_`;
    out.push(`**${who}** · ${i.sent_at}`);
    if (i.quote_text) out.push(`> ${i.quote_text.replace(/\n/g, "\n> ")}`);
    out.push(body);
    for (const a of i.attachments) out.push(`- 📎 ${asText(a.kind) ?? "?"}: ${asText(a.url ?? a.name) ?? ""}`);
    if (i.reactions.length) out.push(`- Cảm xúc: ${i.reactions.map((x) => asText(x.icon) ?? "").filter(Boolean).join(" ")}`);
    out.push("");
  }
  return out.join("\n");
}

/** Conversation transcript → JSON / CSV (Excel-safe) / Markdown. */
export const ExportRenderService = { renderExport } as const;
