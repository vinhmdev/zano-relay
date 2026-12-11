import type { PhoneSyncPhoneStatus, PhoneSyncProgress, PhoneSyncRange } from "../models/sync_overview_model.ts";

/** Ranges at or beyond this many days get the "may take many minutes" hint, as `all` does. */
const LONG_RANGE_DAYS = 90;

const PHONE_STATUS_TEXTS: Record<PhoneSyncPhoneStatus, string> = {
  active: "Điện thoại đang mở Zalo.",
  idle: "Zalo trên điện thoại đang chạy nền; đang đánh thức. Hãy mở Zalo trên điện thoại.",
  waiting_confirm: "Đang chờ bạn bấm xác nhận trên điện thoại.",
  confirmed: "Điện thoại đã xác nhận, đang gửi.",
  confirmed_without_prompt: "Điện thoại đang gửi.",
  rejected: "Điện thoại đã từ chối yêu cầu.",
  cancelled: "Yêu cầu đã bị hủy trên điện thoại.",
  busy: "Điện thoại đang đồng bộ với thiết bị khác.",
  low_storage: "Điện thoại hết dung lượng.",
  logged_out: "Điện thoại đã đăng xuất Zalo.",
};

/** Local calendar date "YYYY-MM-DD" (the date input's format). */
function localDate(atMs: number): string {
  const at = new Date(atMs);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

const number = (value: number): string => value.toLocaleString("vi-VN");

const DAY_MS = 86_400_000;
const RANGE_SLACK_MS = 10 * 60_000;

/** "03/12/2026 17:23" in local time, the order the CLI prints (Intl's vi-VN order differs between runtimes). */
function localAt(atMs: number): string {
  const at = new Date(atMs);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${pad(at.getDate())}/${pad(at.getMonth() + 1)}/${at.getFullYear()} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** The phone sync range picker's rules (ADR-0009). Pure; the server checks `since` again. */
export const PhoneSyncRangeService = {
  /** The `since` the contract takes, or a Vietnamese reason the range cannot be sent. */
  toSince(range: PhoneSyncRange, nowMs: number = Date.now()): { since: string } | { error: string } {
    switch (range.kind) {
      case "all":
        return { since: "all" };
      case "days":
        return Number.isInteger(range.days) && range.days >= 1
          ? { since: `${range.days}d` }
          : { error: "Số ngày phải là số nguyên từ 1 trở lên." };
      case "date":
        if (!/^\d{4}-\d{2}-\d{2}$/.test(range.date)) return { error: "Chọn ngày bắt đầu." };
        return range.date > localDate(nowMs) ? { error: "Ngày bắt đầu không được ở tương lai." } : { since: range.date };
    }
  },

  /**
   * The picker's range for a stored request (QA df55bfe #1 nit): all history for since 0, a number of days when the
   * start is a whole number of days (±1 min) before the request, otherwise the start's local date.
   */
  fromRequest(sinceMs: number, requestedAtMs: number): PhoneSyncRange {
    if (sinceMs <= 0) return { kind: "all" };
    const days = Math.round((requestedAtMs - sinceMs) / DAY_MS);
    if (days >= 1 && Math.abs(requestedAtMs - sinceMs - days * DAY_MS) <= 60_000) return { kind: "days", days };
    return { kind: "date", date: localDate(sinceMs) };
  },

  /** True when the range may run for many minutes (all history, or ≥ 90 days, or a date that far back). */
  isLong(range: PhoneSyncRange, nowMs: number = Date.now()): boolean {
    if (range.kind === "all") return true;
    if (range.kind === "days") return range.days >= LONG_RANGE_DAYS;
    return range.date !== "" && range.date <= localDate(nowMs - LONG_RANGE_DAYS * 86_400_000);
  },

  /** Today as the date input's `max`. */
  today(nowMs: number = Date.now()): string {
    return localDate(nowMs);
  },

  /** "toàn bộ lịch sử" for since_ms 0, the local date otherwise. */
  describeSince(sinceMs: number | undefined): string {
    if (sinceMs === undefined) return "—";
    return sinceMs <= 0 ? "toàn bộ lịch sử" : `từ ${new Date(sinceMs).toLocaleString("vi-VN")}`;
  },

  /**
   * A past phone sync's range as the CLI says it (QA df55bfe #4): "toàn bộ lịch sử", "7 ngày (từ 03/12/2026 17:23)"
   * when it was a whole number of days before `startedAtMs`, otherwise "từ 01/03/2024 00:00". A run starts a little
   * after the request (the daemon picks it up within 60 s), hence the 10-minute slack; the start is always printed.
   */
  describeRange(sinceMs: number, startedAtMs: number): string {
    if (sinceMs <= 0) return "toàn bộ lịch sử";
    const days = Math.round((startedAtMs - sinceMs) / DAY_MS);
    const isWholeDays = days >= 1 && Math.abs(startedAtMs - sinceMs - days * DAY_MS) <= RANGE_SLACK_MS;
    return isWholeDays ? `${days} ngày (từ ${localAt(sinceMs)})` : `từ ${localAt(sinceMs)}`;
  },

  /** One line for where the sync stands. */
  describeProgress(progress: PhoneSyncProgress): string {
    const total = progress.conversations_total === null ? "?" : number(progress.conversations_total);
    switch (progress.stage) {
      case "waiting_phone":
        return progress.phone_status ? PHONE_STATUS_TEXTS[progress.phone_status] : "Đang chờ điện thoại trả lời.";
      case "receiving":
        return progress.conversations_received === 0
          ? `Điện thoại có ${total} hội thoại trong khoảng này; đang nhận tin.`
          : `Đã nhận ${number(progress.conversations_received)}/${total} hội thoại, ${number(progress.messages_received)} tin.`;
      case "resolving_ids":
        return `Đã nhận đủ ${number(progress.messages_received)} tin; đang hỏi Zalo id người gửi (lượt ${number(progress.id_lookups)}, có giãn nhịp).`;
      case "saving":
        return `Đang lưu ${number(progress.messages_received)} tin của ${total} hội thoại.`;
    }
  },
};
