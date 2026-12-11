import type { LoginStateInput, LoginStateView } from "../models/session_check_model.ts";

const pad = (n: number): string => String(n).padStart(2, "0");

/** "13:19", or "13:19 ngày 09/12" when it was not today (local time). */
function clock(at: number, now: number): string {
  const d = new Date(at);
  const today = new Date(now);
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  return sameDay ? hhmm : `${hhmm} ngày ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
}

/**
 * The login state and its text (QA F4), the one function every surface uses. Order: no session → Chưa đăng nhập;
 * refused by Zalo → Đã bị đăng xuất; a connected listener → Đang chạy, đã kết nối; otherwise exactly what is known
 * (running but not connected, or a saved session with the daemon stopped / not installed). A saved file alone is
 * never "logged in".
 */
function describe(i: LoginStateInput, now: number = Date.now()): LoginStateView {
  const none = { refusedAt: null };
  if (i.check.state === "missing") return { code: "not_logged_in", text: "Chưa đăng nhập", ...none };
  if (i.check.state === "refused") {
    const at = i.check.refusedAt ?? now;
    return { code: "logged_out", text: `Đã bị đăng xuất (Zalo huỷ phiên lúc ${clock(at, now)})`, refusedAt: at };
  }
  if (i.listener?.isConnected) {
    return { code: "connected", text: i.listener.holderKind === "daemon" ? "Đang chạy, đã kết nối" : `Lệnh ${i.listener.holderKind} đang chạy, đã kết nối`, ...none };
  }
  if (i.listener !== null || i.daemon === "running") return { code: "running_not_connected", text: "Đang chạy, chưa kết nối", ...none };
  if (i.daemon === "stopped") return { code: "saved_stopped", text: "Có phiên đã lưu, dịch vụ đang dừng", ...none };
  if (i.daemon === "not_installed") return { code: "saved_not_installed", text: "Có phiên đã lưu, chưa cài dịch vụ", ...none };
  return { code: "saved_unknown", text: "Có phiên đã lưu, không rõ dịch vụ có chạy không", ...none };
}

export const LoginStateService = { describe, clock } as const;
