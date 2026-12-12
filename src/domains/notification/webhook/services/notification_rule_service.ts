import { DEFAULT_INSTANCE } from "../../../../shared/config/instance_config.ts";
import { ProductNameConfig } from "../../../../shared/config/product_name_config.ts";
import { ToolResultService } from "../../../../shared/mcp/tool_result_service.ts";
import type { MessageSource } from "../../../messaging/messages/index.ts";
import type { NewMessage } from "../../../sync/ingest/index.ts";
import type { NotificationBatch } from "../models/notification_batch_model.ts";
import type { NotifySettings } from "../models/notify_settings_model.ts";
import type { SessionLostReason } from "../../../identity/session/index.ts";
import type { MessagesNotification, NotificationSource, SentWebhookNotification, SessionLostNotification, WebhookNotification } from "../models/webhook_notification_model.ts";

/**
 * Whether a new message wakes the webhook (ADR-0004, "which messages notify"):
 * - only messages the listener delivered live (`listen`) or caught up after a reconnect
 *   (`old_messages`); never cloud history (periodic sync, `sync_now`), phone sync or our own sends;
 * - never the account's own messages unless `include_self`;
 * - only conversations in `conversations` when it is a list of zalo_thread_ids;
 * - a caught-up message (`old_messages`) only when it is younger than `max_age_hours`, newer than the
 *   newest message already notified in its conversation (`notified_through_at`), and nothing in the
 *   conversation sent at or after it is *history*: a stored message that could not notify by itself
 *   (cloud history or phone sync, a send, or the account's own message without `include_self`).
 *   Live and caught-up messages that could notify do not count, wherever they sit (in the open batch,
 *   already notified, or stored while the webhook was off): a message missed during an outage still
 *   notifies after a newer live one was stored first (QA L1), while history a periodic sync stored
 *   still marks older gaps as seen (review finding #6).
 *
 * `storedSince` lists the (source, is_self) pairs stored in the conversation at or after the message's
 * sent_at; it is only called for caught-up messages.
 */
function isNotifiable(
  m: NewMessage, s: NotifySettings, batch: NotificationBatch | null, now: number,
  storedSince: () => ReadonlyArray<{ source: MessageSource; isSelf: boolean }> = () => [],
): boolean {
  if (!couldNotify(m, s)) return false;
  if (s.conversations !== "all" && !s.conversations.includes(m.zaloThreadId)) return false;
  if (m.source === "old_messages") {
    if (now - m.sentAt > s.maxAgeMs) return false;
    if (m.sentAt <= (batch?.notifiedThroughAt ?? 0)) return false;
    if (storedSince().some((x) => !couldNotify(x, s))) return false;
  }
  return true;
}

/** A message of this source and sender could notify by itself (before the conversation and age rules). */
function couldNotify(x: { source: MessageSource; isSelf: boolean }, s: NotifySettings): boolean {
  return (x.source === "listen" || x.source === "old_messages") && (!x.isSelf || s.includeSelf);
}

/** The batch's debounce window has closed (quiet for debounceMs) or it has waited maxWaitMs since its first message. */
function isBatchDue(b: NotificationBatch, s: NotifySettings, now: number): boolean {
  if (b.pendingCount === 0 || b.firstSeenAt === null || b.lastSeenAt === null) return false;
  return now - b.lastSeenAt >= s.debounceMs || now - b.firstSeenAt >= s.maxWaitMs;
}

/**
 * Soft incidents say "still retrying by itself" (Zalo unreachable at login, the listener taken by another
 * Zalo Web): any other reason replaces them (ADR-0004 §7).
 */
function isSoftReason(reason: SessionLostReason): boolean {
  return reason === "login_unavailable" || reason === "listener_kicked";
}

/** What the listener just proved: the session works (`connected`), or the listener stays (`stable`). */
export type ListenerRecovery = "connected" | "stable";

/**
 * Whether this listener event ends an open incident of `reason`: a connect needs a valid session, so it
 * ends every reason except `listener_kicked`, where Zalo may still close the connection at once; that one
 * ends only when a connection stayed up (`stable`).
 */
function isResolvedBy(reason: SessionLostReason, event: ListenerRecovery): boolean {
  return event === "stable" ? reason === "listener_kicked" : reason !== "listener_kicked";
}

/**
 * What the owner should do about an open incident, in Vietnamese: the one text for the log, `webhook status`
 * and MCP, naming the config page of `page` (the command, with --instance for a named instance). A soft reason
 * never says the session is lost or asks for a restart: the daemon recovers by itself. A lost session is fixed by a
 * QR login on the page. On macOS that reinstalls and starts the background listener by itself (ADR-0008); the text
 * does not assume it, though: the listener may be a `listen` or `daemon` run from a terminal, or not on macOS, and
 * then the owner starts that command again.
 */
const RELOGIN = (page: string): string => `Đăng nhập lại bằng mã QR trên trang cấu hình (${page}). `
  + "Trên macOS, nghe tin nền tự bật lại ngay sau đó; nếu đang chạy listen hay daemon ở terminal thì chạy lại lệnh đó.";
const SESSION_LOST_ADVICE: Record<SessionLostReason, (page: string) => string> = {
  no_session: (page) => `Chưa có phiên đăng nhập dùng được. ${RELOGIN(page)}`,
  login_failed: (page) => `Zalo không nhận phiên đã lưu (hết hạn hoặc bị đăng xuất). ${RELOGIN(page)}`,
  duplicate_connection: (page) => "Zalo Web đang mở ở nơi khác (code 3000). Đóng tab đó rồi cho nghe tin lại: trên macOS bấm Bật lại ở thẻ "
    + `Nghe tin mới trên trang cấu hình (${page}); listen hay daemon chạy ở terminal thì chạy lại lệnh đó. Nếu vẫn lỗi: đăng nhập lại bằng mã QR trên trang đó.`,
  kicked: (page) => `Zalo đã đá phiên ra (code 3003). ${RELOGIN(page)}`,
  login_unavailable: (page) => "Daemon đăng nhập không tới được Zalo quá lâu (mạng, Zalo lỗi hoặc giới hạn truy cập); phiên chưa chắc đã mất. "
    + "Daemon vẫn tự thử lại, mỗi lần cách nhau tới 15 phút, và tự chạy lại khi vào được Zalo: không cần khởi động lại. "
    + `Kiểm tra mạng; chỉ khi mạng ổn mà vẫn lỗi lâu: đăng nhập lại trên trang cấu hình (${page}).`,
  listener_kicked: (page) => "Listener bị một phiên Zalo khác chiếm (code 3003 KICKOUT_BY_WORKER, hoặc Zalo đóng kết nối 1006 ngay sau khi mở): "
    + "thường là Zalo Web (chat.zalo.me) của tài khoản này đang mở ở trình duyệt khác. Phiên đăng nhập vẫn dùng được. Đóng phiên Zalo Web đó; "
    + "daemon tự thử lại (thưa dần tới 10 phút một lần) và tự chạy lại, không cần khởi động lại hay đăng nhập lại. "
    + `Chỉ khi đã đóng mà vẫn lỗi lâu: đăng nhập lại trên trang cấu hình (${page}).`,
};

/** The advice for `reason`, for the instance named `instance` (the default one needs no --instance). */
function sessionLostAdvice(reason: SessionLostReason, instance: string): string {
  const page = ProductNameConfig.cliCommand("web", { name: instance, isDefault: instance === DEFAULT_INSTANCE });
  return SESSION_LOST_ADVICE[reason]?.(page) ?? `Sự cố ${String(reason)}: xem log của daemon.`;
}

const messagesDeliveryId = (conversationId: number, first: number, last: number): string => `zalo.messages:${conversationId}:${first}-${last}`;
const sessionLostDeliveryId = (incidentId: number): string => `zalo.session_lost:${incidentId}`;

function messagesNotification(
  b: NotificationBatch,
  c: { zaloThreadId: string; threadType: MessagesNotification["conversation_type"]; name: string },
  policy: { mode: MessagesNotification["send_mode"]; groupTrigger: MessagesNotification["group_trigger"] },
  now: number,
): MessagesNotification {
  const first = b.firstMessageId ?? 0;
  const last = b.lastMessageId ?? first;
  return {
    event: "zalo.messages",
    subject: `zalo:conversation:${b.conversationId}`,
    conversation_id: b.conversationId,
    zalo_thread_id: c.zaloThreadId,
    conversation_type: c.threadType,
    conversation_name: c.name,
    new_message_count: b.pendingCount,
    first_message_id: first,
    last_message_id: last,
    last_sent_at: ToolResultService.timestamp(b.lastSentAt),
    mentions_self: b.mentionsSelf,
    send_mode: policy.mode,
    group_trigger: policy.groupTrigger,
    sent_at: ToolResultService.timestamp(now)?.iso ?? new Date(now).toISOString(),
    delivery_id: messagesDeliveryId(b.conversationId, first, last),
  };
}

function sessionLostNotification(incidentId: number, reason: SessionLostReason, at: number): SessionLostNotification {
  return {
    event: "zalo.session_lost",
    subject: "zalo:session",
    reason,
    at: ToolResultService.timestamp(at),
    delivery_id: sessionLostDeliveryId(incidentId),
  };
}

/**
 * The body as POSTed: the queued payload with `instance` and `account_zalo_uid` appended (ADR-0005). Any value the
 * stored payload already had for these keys is replaced; every other field keeps its value and order.
 */
function sentBody(payloadJson: string, source: NotificationSource): string {
  let queued: WebhookNotification;
  try {
    queued = JSON.parse(payloadJson) as WebhookNotification;
  } catch {
    return payloadJson; // never written by this app (rows are JSON.stringify output); sent as stored rather than lost
  }
  const body: SentWebhookNotification = { ...queued, instance: source.instance, account_zalo_uid: source.account_zalo_uid };
  return JSON.stringify(body);
}

/** Which messages notify, when a batch is due, and the payloads (pure). */
export const NotificationRuleService = {
  isNotifiable, isBatchDue, isSoftReason, isResolvedBy, sessionLostAdvice, messagesNotification, sessionLostNotification, sessionLostDeliveryId, sentBody,
} as const;
