import { test } from "node:test";
import assert from "node:assert/strict";
import { SendPolicyRuleService, type AgentWriteContext } from "../../../../../../src/domains/messaging/send_policies/services/send_policy_rule_service.ts";
import type { ConversationPolicy } from "../../../../../../src/domains/messaging/send_policies/models/conversation_policy_model.ts";
import type { SendPolicy } from "../../../../../../src/domains/messaging/send_policies/models/send_policy_model.ts";

const row = (over: Partial<ConversationPolicy>): ConversationPolicy => ({
  id: 1, accountId: 1, threadType: "group", zaloThreadId: "g", mode: null, groupTrigger: null, isHiddenFromMcp: false, version: 1, updatedAt: 0, updatedBy: "cli", ...over,
});
const policy = (over: Partial<SendPolicy>): SendPolicy => ({
  mode: "draft_only", groupTrigger: null, isHiddenFromMcp: false, isExplicitMode: false, isExplicitTrigger: false, ...over,
});
const ctx = (over: Partial<AgentWriteContext>): AgentWriteContext => ({
  action: "send_message", threadType: "user", conversationId: 7, conversationName: "Bích", anchor: null, ...over,
});
const tagged = { messageId: 9, mentionsOwner: true };
const untagged = { messageId: 9, mentionsOwner: false };

test("effective: the conversation's own values where set, else the account's defaults, else the built-in ones (draft_only, groups mention_only)", () => {
  assert.deepEqual(SendPolicyRuleService.effective(null, null, "user"),
    { mode: "draft_only", groupTrigger: null, isHiddenFromMcp: false, isExplicitMode: false, isExplicitTrigger: false });
  assert.deepEqual(SendPolicyRuleService.effective(null, null, "group"),
    { mode: "draft_only", groupTrigger: "mention_only", isHiddenFromMcp: false, isExplicitMode: false, isExplicitTrigger: false });
  const defaults = { userMode: "auto_send" as const, groupMode: "blocked" as const, groupTrigger: "needs_answer" as const };
  assert.equal(SendPolicyRuleService.effective(defaults, null, "user").mode, "auto_send");
  assert.deepEqual(SendPolicyRuleService.effective(defaults, row({ isHiddenFromMcp: true }), "group"),
    { mode: "blocked", groupTrigger: "needs_answer", isHiddenFromMcp: true, isExplicitMode: false, isExplicitTrigger: false });
  assert.deepEqual(SendPolicyRuleService.effective(defaults, row({ mode: "auto_send", groupTrigger: "mention_only" }), "group"),
    { mode: "auto_send", groupTrigger: "mention_only", isHiddenFromMcp: false, isExplicitMode: true, isExplicitTrigger: true });
});

test("agent writes: Chặn refuses everything; in Chỉ nháp a text send becomes a draft and other writes are refused (drafts are text only); Cho phép sends", () => {
  const decide = SendPolicyRuleService.agentWriteDecision;
  for (const action of ["send_message", "send_image", "react_to_message", "mark_conversation_read"] as const) {
    const d = decide(policy({ mode: "blocked" }), ctx({ action }));
    assert.equal(d.kind, "refuse", action);
    assert.match(d.kind === "refuse" ? d.reason : "", /chế độ Chặn/, action);
  }
  assert.deepEqual(decide(policy({}), ctx({})), { kind: "draft" });
  for (const action of ["send_image", "send_file", "react_to_message", "undo_message", "mark_conversation_read"] as const) {
    const d = decide(policy({}), ctx({ action }));
    assert.match(d.kind === "refuse" ? d.reason : "", /Chỉ nháp: .*nháp chỉ có chữ/, action);
  }
  assert.match(JSON.stringify(decide(policy({}), ctx({ action: "send_file" }))), /không gửi tệp được/);
  for (const action of ["send_message", "send_image", "undo_message", "mark_conversation_read"] as const) {
    assert.deepEqual(decide(policy({ mode: "auto_send" }), ctx({ action })), { kind: "send" }, action);
  }
});

test("groups: a send needs in_response_to; mention_only needs a tag of the owner; needs_answer without a tag becomes a draft (owner answers 2, 3, 5)", () => {
  const decide = SendPolicyRuleService.agentWriteDecision;
  const reason = (d: ReturnType<typeof decide>): string => (d.kind === "refuse" ? d.reason : `(${d.kind})`);
  const group = (action: AgentWriteContext["action"], anchor: AgentWriteContext["anchor"]) => ctx({ action, threadType: "group", anchor });
  const mentionOnly = policy({ mode: "auto_send", groupTrigger: "mention_only" });
  const needsAnswer = policy({ mode: "auto_send", groupTrigger: "needs_answer" });
  const missingDirect = reason(decide(mentionOnly, group("send_message", null)));
  assert.match(missingDirect, /cần in_response_to/);
  assert.doesNotMatch(missingDirect, /24 giờ/);
  assert.match(reason(decide(mentionOnly, group("send_message", untagged))), /chỉ cho agent trả lời tin nhắn có tag chủ tài khoản \(@All không tính\)/);
  assert.deepEqual(decide(mentionOnly, group("send_message", tagged)), { kind: "send" });
  assert.deepEqual(decide(needsAnswer, group("send_message", untagged)), { kind: "draft" });
  assert.deepEqual(decide(needsAnswer, group("send_message", tagged)), { kind: "send" });
  // draft_only group: the anchor rules still apply, then the send becomes a draft
  const missingDraft = reason(decide(policy({ groupTrigger: "mention_only" }), group("send_message", null)));
  assert.match(missingDraft, /cần in_response_to/);
  assert.doesNotMatch(missingDraft, /24 giờ/);
  assert.match(reason(decide(policy({ groupTrigger: "mention_only" }), group("send_message", untagged))), /@All không tính/);
  assert.deepEqual(decide(policy({ groupTrigger: "mention_only" }), group("send_message", tagged)), { kind: "draft" });
  assert.deepEqual(decide(policy({ groupTrigger: "needs_answer" }), group("send_message", untagged)), { kind: "draft" });
  // reactions and files in a group need no anchor
  assert.deepEqual(decide(mentionOnly, group("react_to_message", null)), { kind: "send" });
  assert.deepEqual([
    SendPolicyRuleService.draftTriggerKind("user", null), SendPolicyRuleService.draftTriggerKind("group", tagged), SendPolicyRuleService.draftTriggerKind("group", untagged),
  ], ["direct", "mention", "needs_answer"]);
});

test("pings: never hidden or blocked; a mention_only group only on a tag of the owner or into an open batch", () => {
  const ping = SendPolicyRuleService.isPingable;
  assert.equal(ping(policy({}), false, false), true, "a 1-1 chat in draft_only pings");
  assert.equal(ping(policy({ isHiddenFromMcp: true, mode: "auto_send" }), true, true), false);
  assert.equal(ping(policy({ mode: "blocked" }), true, true), false);
  const mentionOnly = policy({ groupTrigger: "mention_only" });
  assert.deepEqual([ping(mentionOnly, false, false), ping(mentionOnly, true, false), ping(mentionOnly, false, true)], [false, true, true]);
  assert.equal(ping(policy({ groupTrigger: "needs_answer" }), false, false), true);
});
