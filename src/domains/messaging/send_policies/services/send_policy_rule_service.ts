import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import type { ConversationPolicy } from "../models/conversation_policy_model.ts";
import type { SendPolicyDefault } from "../models/send_policy_default_model.ts";
import { BUILT_IN_SEND_POLICY_DEFAULT, type GroupTrigger, type SendMode, type SendPolicy } from "../models/send_policy_model.ts";


/** Every agent write the policy decides on: the outbound actions and create_draft. */
export type AgentWriteAction = "send_message" | "send_image" | "send_file" | "react_to_message" | "undo_message" | "mark_conversation_read" | "create_draft";

const ACTION_VERBS: Record<Exclude<AgentWriteAction, "send_message" | "create_draft">, string> = {
  send_image: "gửi ảnh", send_file: "gửi tệp", react_to_message: "thả cảm xúc", undo_message: "thu hồi tin", mark_conversation_read: "đánh dấu đã đọc",
};

/** What the gate knows about one agent write. */
export interface AgentWriteContext {
  action: AgentWriteAction;
  threadType: ThreadType;
  conversationId: number;
  conversationName: string;
  /**
   * The incoming message the write answers (`in_response_to`), already checked to be another person's message of this
   * conversation from the last 24 h; `mentionsOwner` is true only when it tags the owner by uid (@All does not count).
   * null when none was given.
   */
  anchor: { messageId: number; mentionsOwner: boolean } | null;
}

/** The account's defaults, or the built-in ones while the account has no row yet. */
function defaultsOf(d: Pick<SendPolicyDefault, "userMode" | "groupMode" | "groupTrigger"> | null): { userMode: SendMode; groupMode: SendMode; groupTrigger: GroupTrigger } {
  return d ?? BUILT_IN_SEND_POLICY_DEFAULT;
}

/** The policy that applies: the conversation's own values where set, else the defaults for its thread type. */
function effective(d: Pick<SendPolicyDefault, "userMode" | "groupMode" | "groupTrigger"> | null, row: ConversationPolicy | null, threadType: ThreadType): SendPolicy {
  const defaults = defaultsOf(d);
  const isGroup = threadType === "group";
  return {
    mode: row?.mode ?? (isGroup ? defaults.groupMode : defaults.userMode),
    groupTrigger: isGroup ? (row?.groupTrigger ?? defaults.groupTrigger) : null,
    isHiddenFromMcp: row?.isHiddenFromMcp ?? false,
    isExplicitMode: row?.mode != null,
    isExplicitTrigger: isGroup && row?.groupTrigger != null,
  };
}

const who = (c: AgentWriteContext): string => `${c.threadType === "group" ? "nhóm" : "hội thoại"} "${c.conversationName}" (id ${c.conversationId})`;

/**
 * Why an agent (origin mcp) may not make this write here, or null when the mode allows it (ADR-0007 §6 steps 4 and 5, as
 * built: a send in `draft_only` is refused with a pointer to create_draft rather than turned into a draft). Addressed to
 * the agent, in Vietnamese with one English sentence. A group write that needs an anchor and has none is refused here.
 */
function agentWriteRefusal(policy: SendPolicy, c: AgentWriteContext): string | null {
  if (policy.mode === "blocked") {
    return `${who(c)} đang ở chế độ Chặn: agent không gửi, không thả cảm xúc, không tạo nháp ở đây (vẫn đọc được). Chỉ chủ tài khoản đổi chế độ, `
      + "ở mục Quyền gửi của trang cấu hình. (The owner blocked this conversation: no writes or drafts.)";
  }
  const isGroup = c.threadType === "group";
  const isText = c.action === "send_message" || c.action === "create_draft";
  if (!isText && policy.mode === "draft_only") {
    return `${who(c)} ở chế độ Chỉ nháp: agent chỉ được tạo nháp tin nhắn (create_draft), không ${ACTION_VERBS[c.action as keyof typeof ACTION_VERBS]}. `
      + "(Draft-only conversation: only create_draft is allowed.)";
  }
  if (c.action === "send_message" && policy.mode === "draft_only") {
    return `${who(c)} ở chế độ Chỉ nháp: agent không gửi thẳng được. Gọi create_draft với cùng conversation và text`
      + `${isGroup ? ", in_response_to" : ""} để chủ tài khoản duyệt rồi gửi. (Draft-only conversation: call create_draft instead; the owner sends it.)`;
  }
  if (!isText || !isGroup) return null;
  if (c.anchor === null) {
    return `trong nhóm, ${c.action} cần in_response_to: message_id của tin nhắn người khác gửi trong nhóm này trong 24 giờ qua mà agent đang trả lời. `
      + "(In a group, pass in_response_to: the incoming message you answer.)";
  }
  if (c.anchor.mentionsOwner) return null;
  if (policy.groupTrigger === "mention_only") {
    return `${who(c)} chỉ cho agent trả lời tin nhắn có tag chủ tài khoản (@All không tính); tin ${c.anchor.messageId} không tag chủ tài khoản. `
      + "(mention_only group: answer only messages that tag the owner.)";
  }
  if (c.action === "send_message") {
    return `${who(c)} ở chế độ "Khi cần trả lời": tin ${c.anchor.messageId} không tag chủ tài khoản nên agent chỉ được tạo nháp (create_draft) để chủ tài khoản duyệt. `
      + "(Without a tag of the owner, only create_draft is allowed.)";
  }
  return null;
}

/** How a draft came about (drafts.trigger_kind): a 1-1 chat, a tag of the owner in a group, or a group message judged to need the owner. */
function draftTriggerKind(threadType: ThreadType, anchor: AgentWriteContext["anchor"]): "direct" | "mention" | "needs_answer" {
  if (threadType === "user") return "direct";
  return anchor?.mentionsOwner ? "mention" : "needs_answer";
}

/**
 * Whether a new incoming message wakes agents (ADR-0007 §8.1): never in a conversation hidden from agents or blocked; in a
 * `mention_only` group only a message that tags the owner opens a batch, and later messages join a batch already open.
 */
function isPingable(policy: SendPolicy, mentionsOwner: boolean, isBatchOpen: boolean): boolean {
  if (policy.isHiddenFromMcp || policy.mode === "blocked") return false;
  if (policy.groupTrigger === "mention_only") return mentionsOwner || isBatchOpen;
  return true;
}

/** Pure rules of per-conversation send modes: the effective policy, the agent gate, pings. */
export const SendPolicyRuleService = { effective, agentWriteRefusal, draftTriggerKind, isPingable } as const;
