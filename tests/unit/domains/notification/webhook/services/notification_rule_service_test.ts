import { test } from "node:test";
import assert from "node:assert/strict";
import type { NotificationBatch } from "../../../../../../src/domains/notification/webhook/models/notification_batch_model.ts";
import type { NotifySettings } from "../../../../../../src/domains/notification/webhook/models/notify_settings_model.ts";
import { NotificationRuleService } from "../../../../../../src/domains/notification/webhook/services/notification_rule_service.ts";
import type { MessageSource } from "../../../../../../src/domains/messaging/messages/index.ts";
import type { NewMessage } from "../../../../../../src/domains/sync/ingest/index.ts";

const { isNotifiable, isBatchDue, messagesNotification, sessionLostNotification, sentBody } = NotificationRuleService;
const NOW = 1_800_000_000_000;

const settings = (over: Partial<NotifySettings> = {}): NotifySettings => ({
  targetsFile: "/nonexistent/webhook_targets.json", webhookUrl: "https://hooks.example/x", includeSelf: false, debounceMs: 20_000, maxWaitMs: 40_000, conversations: "all",
  timeoutMs: 10_000, maxAttempts: 20, maxAgeMs: 24 * 3_600_000, ...over,
});
const msg = (over: Partial<NewMessage> = {}): NewMessage => ({
  accountId: 1, messageId: 10, conversationId: 3, threadType: "user", zaloThreadId: "7001", source: "listen", isSelf: false,
  sentAt: NOW - 1000, mentionUids: [], ...over,
});
const batch = (over: Partial<NotificationBatch> = {}): NotificationBatch => ({
  conversationId: 3, accountId: 1, notifiedThroughAt: NOW - 30_000, pendingCount: 0, firstMessageId: null, lastMessageId: null,
  lastSentAt: null, mentionsSelf: false, firstSeenAt: null, lastSeenAt: null, ...over,
});

test("only live (listen) and caught-up (old_messages) messages notify; never cloud history, phone sync or own sends", () => {
  assert.equal(isNotifiable(msg(), settings(), null, NOW), true);
  for (const source of ["cloud_history", "phone_sync", "sent"] as const) assert.equal(isNotifiable(msg({ source }), settings(), null, NOW), false, source);
});

test("the account's own messages notify only with include_self", () => {
  assert.equal(isNotifiable(msg({ isSelf: true }), settings(), null, NOW), false);
  assert.equal(isNotifiable(msg({ isSelf: true }), settings({ includeSelf: true }), null, NOW), true);
});

test("conversations: all, or only the listed zalo_thread_ids", () => {
  assert.equal(isNotifiable(msg({ zaloThreadId: "4001" }), settings({ conversations: ["4001"] }), null, NOW), true);
  assert.equal(isNotifiable(msg({ zaloThreadId: "7001" }), settings({ conversations: ["4001"] }), null, NOW), false);
});

test("catch-up notifies only messages newer than the last notified one, with no newer history stored, and younger than max_age_hours", () => {
  const old = (sentAt: number) => msg({ source: "old_messages", sentAt });
  const since = (...xs: Array<[MessageSource, boolean]>) => () => xs.map(([source, isSelf]) => ({ source, isSelf }));
  // never notified, nothing newer stored
  assert.equal(isNotifiable(old(NOW - 10_000), settings(), null, NOW), true);
  // notified before: the newest notified message is the line
  assert.equal(isNotifiable(old(NOW - 20_000), settings(), batch(), NOW), true);
  assert.equal(isNotifiable(old(NOW - 40_000), settings(), batch(), NOW), false);
  // newer live / caught-up messages from others do not hide a missed one (QA L1) ...
  assert.equal(isNotifiable(old(NOW - 20_000), settings(), batch(), NOW, since(["listen", false], ["old_messages", false])), true);
  // ... newer history does (review finding #6): cloud, phone sync, a send, or the account's own message
  for (const h of [["cloud_history", false], ["phone_sync", false], ["sent", true], ["listen", true]] as Array<[MessageSource, boolean]>) {
    assert.equal(isNotifiable(old(NOW - 20_000), settings(), batch(), NOW, since(["listen", false], h)), false, h.join("/"));
  }
  // the account's own live message is not history when it could notify itself (include_self)
  assert.equal(isNotifiable(old(NOW - 20_000), settings({ includeSelf: true }), batch(), NOW, since(["listen", true])), true);
  // a long outage: messages older than max_age are history, not news
  assert.equal(isNotifiable(old(NOW - 25 * 3_600_000), settings(), null, NOW), false);
  // live messages ignore the watermark and stored history (they are new by definition)
  assert.equal(isNotifiable(msg({ sentAt: NOW - 40_000 }), settings(), batch(), NOW, since(["cloud_history", false])), true);
});

test("a batch is due once quiet for the debounce window, or at the latest after the max wait", () => {
  const open = (firstSeenAt: number, lastSeenAt: number) => batch({ pendingCount: 2, firstMessageId: 1, lastMessageId: 2, lastSentAt: NOW, firstSeenAt, lastSeenAt });
  assert.equal(isBatchDue(open(NOW - 10_000, NOW - 5_000), settings(), NOW), false);
  assert.equal(isBatchDue(open(NOW - 25_000, NOW - 20_000), settings(), NOW), true, "quiet for 20 s");
  assert.equal(isBatchDue(open(NOW - 40_000, NOW - 1_000), settings(), NOW), true, "busy, but waited 2 x the window");
  assert.equal(isBatchDue(batch(), settings(), NOW), false, "no open batch");
});

test("payloads carry ids, counts and times, never content, and a stable delivery_id and subject", () => {
  const p = messagesNotification(batch({ pendingCount: 3, firstMessageId: 12, lastMessageId: 14, lastSentAt: NOW, mentionsSelf: true, firstSeenAt: NOW, lastSeenAt: NOW }),
    { zaloThreadId: "4001", threadType: "group", name: "Gia đình" }, { mode: "draft_only", groupTrigger: "mention_only" }, NOW);
  assert.equal(p.delivery_id, "zalo.messages:3:12-14");
  assert.equal(p.send_mode, "draft_only");
  assert.equal(p.group_trigger, "mention_only");
  assert.equal(p.subject, "zalo:conversation:3");
  assert.deepEqual(Object.keys(p).sort(), ["conversation_id", "conversation_name", "conversation_type", "delivery_id", "event", "first_message_id",
    "group_trigger", "last_message_id", "last_sent_at", "mentions_self", "new_message_count", "send_mode", "sent_at", "subject", "zalo_thread_id"]);
  assert.equal(p.last_sent_at?.epoch_ms, NOW);
  const s = sessionLostNotification(7, "kicked", NOW);
  assert.deepEqual(Object.keys(s).sort(), ["at", "delivery_id", "event", "reason", "subject"]);
  assert.equal(s.delivery_id, "zalo.session_lost:7");
});

test("the sent body appends instance and account_zalo_uid and changes nothing else (ADR-0005, additive)", () => {
  const queued = sessionLostNotification(7, "kicked", NOW);
  const sent = JSON.parse(sentBody(JSON.stringify(queued), { instance: "work", account_zalo_uid: "4001" })) as Record<string, unknown>;
  assert.deepEqual(sent, { ...queued, instance: "work", account_zalo_uid: "4001" });
  assert.deepEqual(Object.keys(sent), [...Object.keys(queued), "instance", "account_zalo_uid"]);
  // a stored value for these keys is replaced, never duplicated
  assert.deepEqual(JSON.parse(sentBody('{"a":1,"instance":"old"}', { instance: "new", account_zalo_uid: null })), { a: 1, instance: "new", account_zalo_uid: null });
  // something that is not JSON goes out as stored
  assert.equal(sentBody("not json", { instance: "x", account_zalo_uid: null }), "not json");
});

test("session advice names the config page with the instance, never asks to restart the daemon, and does not assume the launchd job (ADR-0008)", () => {
  const reasons = ["no_session", "login_failed", "duplicate_connection", "kicked", "login_unavailable", "listener_kicked"] as const;
  for (const reason of reasons) {
    const named = NotificationRuleService.sessionLostAdvice(reason, "cong-viec");
    assert.doesNotMatch(named, /khởi động lại daemon|make daemon-install|kickstart/, reason);
    assert.match(named, /trang cấu hình \(npx github:vinhmdev\/zano-relay --instance cong-viec web\)/, reason);
    assert.doesNotMatch(NotificationRuleService.sessionLostAdvice(reason, "default"), /--instance/, `${reason}: the default instance needs no flag`);
  }
  for (const reason of ["no_session", "login_failed", "kicked"] as const) {
    assert.match(NotificationRuleService.sessionLostAdvice(reason, "default"),
      /Đăng nhập lại bằng mã QR trên trang cấu hình \(npx github:vinhmdev\/zano-relay web\)\. Trên macOS, nghe tin nền tự bật lại ngay sau đó; nếu đang chạy listen hay daemon ở terminal thì chạy lại lệnh đó\.$/, reason);
  }
  assert.match(NotificationRuleService.sessionLostAdvice("duplicate_connection", "default"), /Đóng tab đó rồi cho nghe tin lại: trên macOS bấm Bật lại ở thẻ Nghe tin mới[\s\S]*listen hay daemon chạy ở terminal thì chạy lại lệnh đó/);
});
