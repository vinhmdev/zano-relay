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

test("agent writes: Chặn refuses everything; Chỉ nháp allows only create_draft and points a send to it; Cho phép sends", () => {
  const refuse = SendPolicyRuleService.agentWriteRefusal;
  for (const action of ["send_message", "send_image", "react_to_message", "create_draft"] as const) {
    assert.match(refuse(policy({ mode: "blocked" }), ctx({ action })) ?? "", /chế độ Chặn/, action);
  }
  assert.match(refuse(policy({}), ctx({})) ?? "", /Chỉ nháp: agent không gửi thẳng được\. Gọi create_draft với cùng conversation và text để/);
  assert.match(refuse(policy({}), ctx({ action: "send_file" })) ?? "", /chỉ được tạo nháp tin nhắn \(create_draft\), không gửi tệp/);
  assert.equal(refuse(policy({}), ctx({ action: "create_draft" })), null);
  for (const action of ["send_message", "send_image", "undo_message", "mark_conversation_read"] as const) {
    assert.equal(refuse(policy({ mode: "auto_send" }), ctx({ action })), null, action);
  }
});

test("groups: a text write needs in_response_to; mention_only needs a tag of the owner; needs_answer without a tag only drafts (owner answers 2, 3, 5)", () => {
  const refuse = SendPolicyRuleService.agentWriteRefusal;
  const group = (action: AgentWriteContext["action"], anchor: AgentWriteContext["anchor"]) => ctx({ action, threadType: "group", anchor });
  const mentionOnly = policy({ mode: "auto_send", groupTrigger: "mention_only" });
  const needsAnswer = policy({ mode: "auto_send", groupTrigger: "needs_answer" });
  assert.match(refuse(mentionOnly, group("send_message", null)) ?? "", /cần in_response_to/);
  assert.match(refuse(mentionOnly, group("create_draft", null)) ?? "", /cần in_response_to/);
  assert.match(refuse(mentionOnly, group("send_message", untagged)) ?? "", /chỉ cho agent trả lời tin nhắn có tag chủ tài khoản \(@All không tính\)/);
  assert.match(refuse(mentionOnly, group("create_draft", untagged)) ?? "", /@All không tính/);
  assert.equal(refuse(mentionOnly, group("send_message", tagged)), null);
  assert.match(refuse(needsAnswer, group("send_message", untagged)) ?? "", /chỉ được tạo nháp \(create_draft\)/);
  assert.equal(refuse(needsAnswer, group("create_draft", untagged)), null);
  assert.equal(refuse(needsAnswer, group("send_message", tagged)), null);
  // draft_only group: a send points to create_draft with in_response_to
  assert.match(refuse(policy({ groupTrigger: "mention_only" }), group("send_message", tagged)) ?? "", /create_draft với cùng conversation và text, in_response_to/);
  // reactions and files in a group need no anchor
  assert.equal(refuse(mentionOnly, group("react_to_message", null)), null);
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
