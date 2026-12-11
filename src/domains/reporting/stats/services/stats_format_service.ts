import { TimeService } from "../../../../core/time/time_service.ts";
import { ValueTextService } from "../../../../core/text/value_text_service.ts";
import type { Stats } from "../models/stats_model.ts";

const iso = TimeService.iso;

function formatStats(s: Stats): string {
  const out: string[] = [];
  out.push(`Schema version: ${s.schemaVersion}`, "", "Số dòng theo bảng:");
  const w = Math.max(...Object.keys(s.counts).map((k) => k.length));
  for (const [k, v] of Object.entries(s.counts)) out.push(`  ${k.padEnd(w)}  ${v}`);
  if (s.messagesBySource.length) {
    out.push("", "Tin nhắn theo nguồn:");
    for (const r of s.messagesBySource) out.push(`  ${String(r.source).padEnd(14)}  ${String(r.n)}`);
  }
  out.push("", "Hội thoại nhiều tin nhất:");
  if (!s.topConversations.length) out.push("  (chưa có)");
  for (const c of s.topConversations) {
    out.push(`  #${String(c.id).padEnd(5)} ${String(c.thread_type).padEnd(5)} ${String(c.messages).padStart(6)} tin  cuối: ${iso(c.last_message_at as number | null).padEnd(24)}  ${String(c.title)}`);
  }
  out.push("", "Lần chạy gần nhất:");
  if (!s.lastRuns.length) out.push("  (chưa có)");
  for (const r of s.lastRuns) {
    out.push(`  ${String(r.command).padEnd(6)} ${String(r.status).padEnd(8)} bắt đầu ${iso(r.started_at as number)}  kết thúc ${iso(r.finished_at as number | null) || "-"}${r.error ? `  lỗi: ${(ValueTextService.asText(r.error) ?? "").split("\n")[0] ?? ""}` : ""}`);
  }
  return out.join("\n");
}

/** Plain-text rendering of Stats. */
export const StatsFormatService = { formatStats } as const;
