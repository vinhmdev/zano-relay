import type { Draft } from "../models/draft_model.ts";

/** Caps of ADR-0007 §7.2: individual notices per 10 minutes and per hour, then one digest at most every 10 minutes. */
const CLOUD_NOTICE_CAPS = {
  perTenMinutes: 5,
  perHour: 20,
  digestEveryMs: 10 * 60_000,
  /** drafts listed by name in a digest; the rest are counted */
  digestListed: 10,
} as const;

/** Longest excerpt of a quoted or listed message in a notice. */
const EXCERPT_CHARS = 160;
const DIGEST_EXCERPT_CHARS = 50;
/** Starts every line of the draft in a notice. */
const DRAFT_LINE_MARK = "│ ";

/** What a notice says about the message the draft answers. */
export interface NoticeAnchor {
  senderName: string | null;
  sentAt: number;
  text: string | null;
}

/** What to post now for the drafts waiting for a notice. */
export type NoticePlan = { kind: "notices"; drafts: Draft[] } | { kind: "digest"; drafts: Draft[] } | { kind: "wait" };

/** How Zano-relay posts went in the last 10 minutes and the last hour, and when the last digest went out. */
export interface NoticeLoad {
  postsInTenMinutes: number;
  postsInHour: number;
  lastDigestAt: number | null;
}

/** Why a draft is no longer open, as the owner reads it in Cloud. */
export type DraftClosedHow = "sent_page" | "sent_cloud" | "failed" | "discarded_owner" | "discarded_agent" | "owner_replied" | "blocked" | "expired" | "other";

function excerpt(text: string | null, chars: number): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  if (flat === "") return "(không có chữ)";
  return flat.length > chars ? `${flat.slice(0, chars - 1)}…` : flat;
}

function clock(at: number, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat("vi-VN", { hour: "2-digit", minute: "2-digit", hour12: false, ...(timeZone ? { timeZone } : {}) }).format(at);
}

/** The target's name in quotes; a chat whose name was never stored is named by its Zalo id, which a post never shows. */
function named(d: Draft): string {
  if (d.targetLabel !== d.zaloThreadId) return `"${d.targetLabel}"`;
  return d.threadType === "group" ? "nhóm chưa rõ tên" : "người chưa rõ tên";
}

function target(d: Draft): string {
  if (d.targetLabel === d.zaloThreadId) return d.threadType === "group" ? "Nhóm chưa rõ tên" : "Chat chưa rõ tên";
  return d.threadType === "group" ? `Nhóm "${d.targetLabel}"` : `Chat với "${d.targetLabel}"`;
}

/** The draft as a notice shows it: each of its lines after "│ " (what "ok" sends is the text without that mark). */
function draftLines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => `${DRAFT_LINE_MARK}${line}`);
}

/** Messages the other side sent after the draft was written, as a notice shows them. */
export interface NoticeNewer {
  count: number;
  latest: NoticeAnchor | null;
}

/**
 * The notice of one draft (ADR-0007 §7.2): code and target, the message it answers, the draft (each line after "│ "), the
 * agent's reason when it has one, the messages that came after it (from the other side, and sent from the account: a
 * reply of the owner's own, another draft sent there), and the two commands. Every Zano-relay post starts with "Nháp <code>" or "Zano-relay:"
 * (CloudReplyService.isOwnPost).
 */
function notice(d: Draft, anchor: NoticeAnchor | null, timeZone?: string, newer: NoticeNewer | null = null, sent: NoticeNewer | null = null): string {
  const head = [`Nháp ${d.shortCode}`, target(d)];
  if (anchor) head.push(`trả lời ${anchor.senderName ?? "tin nhắn"} (${clock(anchor.sentAt, timeZone)})`);
  const lines = [head.join(" · ")];
  if (anchor) lines.push(`» ${excerpt(anchor.text, EXCERPT_CHARS)}`);
  // every line of the draft starts with "│ ", so text the agent wrote can never pass for one of Zano-relay's own lines
  lines.push("——", ...draftLines(d.text), "——");
  if (d.reason) lines.push(`Lý do của agent: ${excerpt(d.reason, EXCERPT_CHARS)}`);
  if (newer && newer.count > 0) {
    const latest = newer.latest ? `, mới nhất (${clock(newer.latest.sentAt, timeZone)}): » ${excerpt(newer.latest.text, EXCERPT_CHARS)}` : "";
    lines.push(`Lưu ý: có ${newer.count} tin mới sau khi agent viết nháp${latest}`);
  }
  if (sent && sent.count > 0) {
    const latest = sent.latest ? `, mới nhất (${clock(sent.latest.sentAt, timeZone)}): » ${excerpt(sent.latest.text, EXCERPT_CHARS)}` : "";
    lines.push(`Lưu ý: đã có ${sent.count} tin gửi đi từ tài khoản này sau khi agent viết nháp${latest}`);
  }
  lines.push("Trả lời tin này: \"ok\" để gửi · \"huỷ\" để bỏ. Muốn sửa thì sửa trên trang Nháp.");
  return lines.join("\n");
}

/** One post for many drafts: their codes, targets and the start of each. It informs only; drafts are approved on the page. */
function digest(drafts: readonly Draft[]): string {
  const listed = drafts.slice(0, CLOUD_NOTICE_CAPS.digestListed);
  const lines = [`Zano-relay: ${drafts.length} nháp mới. Mở trang cấu hình Zano-relay trên máy tính để xem và duyệt:`];
  for (const d of listed) lines.push(`${d.shortCode} · ${d.targetLabel === d.zaloThreadId ? named(d) : d.targetLabel}: ${excerpt(d.text, DIGEST_EXCERPT_CHARS)}`);
  if (drafts.length > listed.length) lines.push(`… và ${drafts.length - listed.length} nháp khác`);
  return lines.join("\n");
}

/**
 * Individual notices while fewer than 5 went out in 10 minutes and fewer than 20 in the hour; when the waiting drafts
 * would go over, all of them go in one digest instead, at most one digest every 10 minutes (ADR-0007 §7.2).
 */
function plan(waiting: readonly Draft[], load: NoticeLoad, now: number): NoticePlan {
  if (waiting.length === 0) return { kind: "wait" };
  const room = Math.max(0, Math.min(CLOUD_NOTICE_CAPS.perTenMinutes - load.postsInTenMinutes, CLOUD_NOTICE_CAPS.perHour - load.postsInHour));
  if (waiting.length <= room) return { kind: "notices", drafts: [...waiting] };
  if (load.lastDigestAt !== null && now - load.lastDigestAt < CLOUD_NOTICE_CAPS.digestEveryMs) return { kind: "wait" };
  return { kind: "digest", drafts: [...waiting] };
}

const closedWords: Record<DraftClosedHow, string> = {
  sent_page: "đã gửi trên trang cấu hình",
  sent_cloud: "đã gửi",
  failed: "gửi bị lỗi",
  discarded_owner: "đã bỏ",
  discarded_agent: "agent đã rút lại",
  owner_replied: "đã hủy vì anh đã tự trả lời trong hội thoại",
  blocked: "đã đóng vì hội thoại bị chặn",
  expired: "đã hết hạn",
  other: "đã đóng",
};

function closedHow(d: Draft): DraftClosedHow {
  if (d.status === "sent") return d.decidedVia === "owner_ui" ? "sent_page" : "sent_cloud";
  if (d.status === "failed") return "failed";
  if (d.status === "expired") return "expired";
  if (d.status === "discarded") {
    if (d.discardReason === "agent") return "discarded_agent";
    if (d.discardReason === "owner_replied") return "owner_replied";
    if (d.discardReason === "blocked") return "blocked";
    return "discarded_owner";
  }
  return "other";
}

/**
 * The answers Zano-relay posts in Cloud after the owner's reply (ADR-0007 §7.3, "Cloud review, as built"); each starts
 * with "Nháp <code>:" or "Zano-relay:".
 */
const answer = {
  sent: (d: Draft) => `Nháp ${d.shortCode}: đã gửi tới ${named(d)}.`,
  refused: (d: Draft, reason: string) => `Nháp ${d.shortCode}: chưa gửi tới ${named(d)}: ${reason}. Nháp vẫn chờ.`,
  dryRun: (d: Draft) => `Nháp ${d.shortCode}: chạy thử, chưa gửi thật tới ${named(d)}. Nháp vẫn chờ.`,
  failed: (d: Draft, reason: string) => `Nháp ${d.shortCode}: gửi tới ${named(d)} bị lỗi: ${reason}. Tin có thể đã tới; xem hội thoại trước khi gửi lại.`,
  discarded: (d: Draft) => `Nháp ${d.shortCode}: đã bỏ.`,
  sending: (d: Draft) => `Nháp ${d.shortCode}: đang gửi.`,
  hint: (d: Draft) => `Nháp ${d.shortCode}: chỉ hiểu "ok" (gửi) hoặc "huỷ" (bỏ), nên chưa làm gì. Muốn sửa thì sửa trên trang Nháp.`,
  late: (d: Draft) => `Nháp ${d.shortCode}: tin "ok" của anh tới muộn nên chưa gửi. Trả lời "ok" lần nữa nếu vẫn muốn gửi.`,
  closed: (d: Draft, timeZone?: string) => `Nháp ${d.shortCode}: ${closedWords[closedHow(d)]}`
    + (d.decidedAt === null ? "." : ` lúc ${clock(d.decidedAt, timeZone)}.`),
  quoteHint: () => "Zano-relay: để duyệt, giữ tin nháp, chọn Trả lời rồi viết \"ok\" để gửi hoặc \"huỷ\" để bỏ.",
  digestHint: () => "Zano-relay: tin gom chỉ để báo, không duyệt được. Mở trang Nháp để duyệt.",
} as const;

/** Text of every post Zano-relay makes in "Cloud của tôi", and the notice cap (ADR-0007 §7.2, §7.3). Pure. */
export const CloudNoticeService = { notice, digest, plan, answer, closedHow } as const;
