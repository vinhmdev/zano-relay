import type { ToolTimestamp } from "../../../../shared/mcp/tool_result_service.ts";
import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import type { SessionLostReason } from "../../../identity/session/index.ts";
import type { GroupTrigger, SendMode } from "../../../messaging/send_policies/index.ts";

/**
 * `zalo.messages`: new messages arrived in one conversation. Ids, counts and times only: the bot
 * reads the content itself over MCP or SQLite. `conversation_name` is a contact or group name
 * (personal data, kept because the owner's bot wants it).
 */
export interface MessagesNotification {
  event: "zalo.messages";
  /** stable grouping key for every event: `zalo:conversation:<conversation_id>` */
  subject: string;
  conversation_id: number;
  zalo_thread_id: string;
  conversation_type: ThreadType;
  conversation_name: string;
  new_message_count: number;
  first_message_id: number;
  last_message_id: number;
  last_sent_at: ToolTimestamp | null;
  mentions_self: boolean;
  /** the conversation's send mode when the batch closed (ADR-0007 §8.1): auto_send = an agent's send goes out, draft_only = it becomes a draft for the owner */
  send_mode: SendMode;
  /** groups: mention_only or needs_answer; null for a 1-1 conversation */
  group_trigger: GroupTrigger | null;
  /** when this notification was created */
  sent_at: string;
  delivery_id: string;
}

/** `zalo.session_lost`: the daemon cannot receive messages until the owner logs in again. */
export interface SessionLostNotification {
  event: "zalo.session_lost";
  /** `zalo:session` for every session event */
  subject: string;
  reason: SessionLostReason;
  at: ToolTimestamp | null;
  delivery_id: string;
}


/** A notification as queued in `webhook_deliveries.payload_json`. */
export type WebhookNotification = MessagesNotification | SessionLostNotification;

/**
 * Which instance and Zalo account a notification comes from (ADR-0005), added to the body when it is POSTed (so rows
 * queued before instances existed carry them too) and repeated in the headers `X-Zano-Relay-Instance` /
 * `X-Zano-Relay-Account`. Additive: every other field is unchanged.
 */
export interface NotificationSource {
  /** the instance name; `default` for the instance that predates instances */
  instance: string;
  /** `accounts.zalo_uid` of the account the notification is about; null when the database cannot tell which one */
  account_zalo_uid: string | null;
}

/** `zalo.test`: "Gửi thử" on the page or `ping-targets test`; sent at once, never queued. */
export interface TestNotification extends NotificationSource {
  event: "zalo.test";
  subject: "zalo:test";
  is_test: true;
  /** says in words that nothing happened on Zalo, for a bot that reads the body */
  message: string;
  sent_at: string;
  delivery_id: string;
}

/** The JSON body POSTed to the webhook. */
export type SentWebhookNotification = WebhookNotification & NotificationSource;
