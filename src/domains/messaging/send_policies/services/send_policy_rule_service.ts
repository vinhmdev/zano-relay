import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import type { ConversationPolicy } from "../models/conversation_policy_model.ts";
import type { SendPolicyDefault } from "../models/send_policy_default_model.ts";
import { BUILT_IN_SEND_POLICY_DEFAULT, type GroupTrigger, type SendMode, type SendPolicy } from "../models/send_policy_model.ts";


/** Every agent write the policy decides on: the outbound actions. */
export type AgentWriteAction = "send_message" | "send_image" | "send_file" | "react_to_message" | "undo_message" | "mark_conversation_read";

const ACTION_VERBS: Record<Exclude<AgentWriteAction, "send_message">, string> = {
  send_image: "gửi ảnh", send_file: "gửi tệp", react_to_message: "thả cảm xúc", undo_message: "thu hồi tin", mark_conversation_read: "đánh dấu đã đọc",
};

/**
 * What Zano-relay does with one agent write (ADR-0007 "Send modes, as built"): send it, save it as a draft the owner
 * approves (a text send_message only), or refuse it with a reason addressed to the agent.
 */
export type AgentWriteDecision = { kind: "send" } | { kind: "draft" } | { kind: "refuse"; reason: string };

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
 * What happens to an agent's write (origin mcp) here (ADR-0007 §6 steps 4 and 5, as built 14/12): Chặn refuses every
 * write; in a group a reply needs `in_response_to`, and a mention_only group only one that tags the owner; a text
 * send_message into Chỉ nháp, or into a needs_answer group without a tag of the owner, becomes a draft; any other write
 * into Chỉ nháp is refused, because drafts are text only. Reasons are addressed to the agent, in Vietnamese with one
 * English sentence.
 */
function agentWriteDecision(policy: SendPolicy, c: AgentWriteContext): AgentWriteDecision {
  const refuse = (reason: string): AgentWriteDecision => ({ kind: "refuse", reason });
  if (policy.mode === "blocked") {
    return refuse(`${who(c)} đang ở chế độ Chặn: agent không gửi, không thả cảm xúc, không làm gì ở đây (vẫn đọc được). Chỉ chủ tài khoản đổi chế độ, `
      + "ở mục Quyền gửi của trang cấu hình. (The owner blocked this conversation: no writes.)");
  }
  if (c.action !== "send_message") {
    if (policy.mode !== "draft_only") return { kind: "send" };
    return refuse(`${who(c)} ở chế độ Chỉ nháp: tin của agent ở đây thành nháp chờ chủ tài khoản duyệt, mà nháp chỉ có chữ, nên agent không `
      + `${ACTION_VERBS[c.action]} được. Chỉ gửi tin chữ bằng send_message. (Draft-only conversation: only text messages, which become drafts.)`);
  }
  if (c.threadType === "group") {
    if (c.anchor === null) {
      return refuse("trong nhóm, send_message cần in_response_to: message_id của tin nhắn người khác gửi trong nhóm này trong 24 giờ qua mà agent đang trả lời. "
        + "(In a group, pass in_response_to: the incoming message you answer.)");
    }
    if (!c.anchor.mentionsOwner && policy.groupTrigger === "mention_only") {
      return refuse(`${who(c)} chỉ cho agent trả lời tin nhắn có tag chủ tài khoản (@All không tính); tin ${c.anchor.messageId} không tag chủ tài khoản. `
        + "(mention_only group: answer only messages that tag the owner.)");
    }
    if (!c.anchor.mentionsOwner) return { kind: "draft" };
  }
  return policy.mode === "draft_only" ? { kind: "draft" } : { kind: "send" };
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
export const SendPolicyRuleService = { effective, agentWriteDecision, draftTriggerKind, isPingable } as const;
