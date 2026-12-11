import type { SyncProgress } from "../../../../shared/zalo/zalo_client_model.ts";
import type { PhoneSyncPhoneStatus, PhoneSyncProgress } from "../models/phone_sync_progress_model.ts";

/** zca-js SyncDeviceStatus → contract words; an unknown number is kept as null (never guessed). */
const PHONE_STATUSES: Readonly<Record<number, PhoneSyncPhoneStatus>> = {
  1: "active", 2: "idle", 3: "waiting_confirm", 4: "confirmed", 5: "confirmed_without_prompt",
  6: "rejected", 7: "cancelled", 8: "busy", 9: "low_storage", 10: "logged_out",
};

const PHONE_STATUS_TEXTS: Readonly<Record<PhoneSyncPhoneStatus, string>> = {
  active: "điện thoại đang mở Zalo",
  idle: "Zalo trên điện thoại đang chạy nền, đang đánh thức",
  waiting_confirm: "đang chờ bấm xác nhận trên điện thoại",
  confirmed: "điện thoại đã xác nhận, đang gửi",
  confirmed_without_prompt: "điện thoại đang gửi (không cần xác nhận lại)",
  rejected: "điện thoại từ chối",
  cancelled: "điện thoại đã hủy",
  busy: "điện thoại đang đồng bộ với thiết bị khác",
  low_storage: "điện thoại hết dung lượng",
  logged_out: "điện thoại đã đăng xuất Zalo",
};

function start(now: number): PhoneSyncProgress {
  return { stage: "waiting_phone", phoneStatus: null, conversationsTotal: null, conversationsReceived: 0, messagesReceived: 0, idLookups: 0, updatedAt: now };
}

/** Fold one zca-js progress event into the progress so far. */
function apply(p: PhoneSyncProgress, event: SyncProgress, now: number): PhoneSyncProgress {
  switch (event.type) {
    case "device_status":
      return { ...p, phoneStatus: PHONE_STATUSES[Number(event.status)] ?? null, updatedAt: now };
    case "conversations":
      return { ...p, stage: "receiving", conversationsTotal: event.total, updatedAt: now };
    case "messages":
      return {
        ...p, stage: "receiving", conversationsTotal: event.totalConversations,
        conversationsReceived: event.conversations, messagesReceived: event.messages, updatedAt: now,
      };
  }
}

/** One more id lookup (they run once every message has arrived). */
function countIdLookup(p: PhoneSyncProgress, now: number): PhoneSyncProgress {
  return { ...p, stage: "resolving_ids", idLookups: p.idLookups + 1, updatedAt: now };
}

function saving(p: PhoneSyncProgress, now: number): PhoneSyncProgress {
  return { ...p, stage: "saving", updatedAt: now };
}

/** One Vietnamese line for the CLI and the daemon log. */
function describe(p: PhoneSyncProgress): string {
  const total = p.conversationsTotal === null ? "?" : p.conversationsTotal.toLocaleString("vi-VN");
  switch (p.stage) {
    case "waiting_phone":
      return `Điện thoại: ${p.phoneStatus === null ? "đang chờ điện thoại trả lời" : PHONE_STATUS_TEXTS[p.phoneStatus]}.`;
    case "receiving":
      return p.conversationsReceived === 0
        ? `Điện thoại: ${total} hội thoại có tin trong khoảng đã chọn, đang nhận tin${p.phoneStatus ? ` (${PHONE_STATUS_TEXTS[p.phoneStatus]})` : ""}.`
        : `Điện thoại: đã nhận ${p.conversationsReceived.toLocaleString("vi-VN")}/${total} hội thoại, ${p.messagesReceived.toLocaleString("vi-VN")} tin.`;
    case "resolving_ids":
      return `Điện thoại: đã nhận đủ ${p.messagesReceived.toLocaleString("vi-VN")} tin; hỏi Zalo id thật (lượt ${p.idLookups}, có giãn nhịp).`;
    case "saving":
      return `Điện thoại: đang lưu ${p.messagesReceived.toLocaleString("vi-VN")} tin của ${total} hội thoại.`;
  }
}

/** Phone sync progress (ADR-0009): pure folding of zca-js events, and the line shown for it. */
export const PhoneSyncProgressService = { start, apply, countIdLookup, saving, describe } as const;
