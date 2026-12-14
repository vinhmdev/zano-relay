import { test } from "node:test";
import assert from "node:assert/strict";
import { CreateSendPolicyDefaultUseCase } from "../../../../../../src/domains/messaging/send_policies/usecases/create_send_policy_default_usecase.ts";
import { GetSendPolicyUseCase } from "../../../../../../src/domains/messaging/send_policies/usecases/get_send_policy_usecase.ts";
import { ListHiddenConversationsUseCase } from "../../../../../../src/domains/messaging/send_policies/usecases/list_hidden_conversations_usecase.ts";
import { ListSendPolicyChangesUseCase } from "../../../../../../src/domains/messaging/send_policies/usecases/list_send_policy_changes_usecase.ts";
import { SetConversationPolicyUseCase } from "../../../../../../src/domains/messaging/send_policies/usecases/set_conversation_policy_usecase.ts";
import { SetSendPolicyDefaultUseCase } from "../../../../../../src/domains/messaging/send_policies/usecases/set_send_policy_default_usecase.ts";
import { SendPolicyConflictError, SendPolicyInvalidError } from "../../../../../../src/domains/messaging/send_policies/models/send_policy_model.ts";
import { FRIEND_A, GROUP_ID } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { count, memoryDb } from "../../../../../support/database_fixture.ts";
import { seedArchive } from "../../../../../support/mcp_fixture.ts";

async function setup() {
  const db = memoryDb();
  const accountId = await seedArchive(db);
  let t = 1_000;
  const now = () => (t += 1_000);
  const set = new SetConversationPolicyUseCase(db, now);
  const get = new GetSendPolicyUseCase(db);
  const user = { accountId, threadType: "user" as const, zaloThreadId: FRIEND_A };
  const group = { accountId, threadType: "group" as const, zaloThreadId: GROUP_ID };
  return { db, accountId, now, set, get, user, group };
}

test("a conversation's own mode: written with version checks, one history row per real change, the row removed when it matches the default again", async () => {
  const s = await setup();
  assert.equal(s.get.execute(s.user).mode, "draft_only", "built-in default");
  assert.equal(s.get.rowVersion(s.user), null);

  const first = s.set.execute({ key: s.user, targetLabel: "Đạt", change: { mode: "auto_send" }, version: null, by: "owner_ui" });
  assert.deepEqual([first.isChanged, first.policy?.mode, first.policy?.version], [true, "auto_send", 1]);
  assert.equal(s.get.execute(s.user).isExplicitMode, true);
  // a writer that read no row while one exists now, or a stale version, is a conflict; nothing written
  assert.throws(() => s.set.execute({ key: s.user, targetLabel: "Đạt", change: { mode: "blocked" }, version: null, by: "cli" }), SendPolicyConflictError);
  assert.throws(() => s.set.execute({ key: s.user, targetLabel: "Đạt", change: { mode: "blocked" }, version: 7, by: "cli" }), /version 1, không phải 7/);
  // the same values again: no write, no history
  const same = s.set.execute({ key: s.user, targetLabel: "Đạt", change: { mode: "auto_send" }, version: 1, by: "cli" });
  assert.deepEqual([same.isChanged, same.policy?.version], [false, 1]);

  const hidden = s.set.execute({ key: s.user, targetLabel: "Đạt", change: { mode: null, isHiddenFromMcp: true }, version: 1, by: "cli" });
  assert.deepEqual([hidden.policy?.mode, hidden.policy?.isHiddenFromMcp, hidden.policy?.version], [null, true, 2], "a row may exist only to hide");
  assert.deepEqual([...ListHiddenConversationsUseCase.execute(s.db)].map((k) => k.zaloThreadId), [FRIEND_A]);
  const back = s.set.execute({ key: s.user, targetLabel: "Đạt", change: { isHiddenFromMcp: false }, version: 2, by: "owner_ui" });
  assert.deepEqual([back.isChanged, back.policy], [true, null]);
  assert.equal(count(s.db, "conversation_policies"), 0);
  assert.equal(s.get.rowVersion(s.user), null);

  const history = ListSendPolicyChangesUseCase.execute(s.db, s.accountId, 10, null);
  assert.deepEqual(history.changes.map((c) => [c.changedBy, c.before, c.after]), [
    ["owner_ui", { mode: null, group_trigger: null, is_hidden_from_mcp: true }, null],
    ["cli", { mode: "auto_send", group_trigger: null, is_hidden_from_mcp: false }, { mode: null, group_trigger: null, is_hidden_from_mcp: true }],
    ["owner_ui", null, { mode: "auto_send", group_trigger: null, is_hidden_from_mcp: false }],
  ], "newest first");
  assert.ok(history.changes.every((c) => c.targetLabel === "Đạt" && c.subject === "conversation_policy" && c.zaloThreadId === FRIEND_A));
  const paged = ListSendPolicyChangesUseCase.execute(s.db, s.accountId, 2, null);
  assert.equal(paged.changes.length, 2);
  assert.deepEqual(ListSendPolicyChangesUseCase.execute(s.db, s.accountId, 2, paged.nextBeforeId).changes.map((c) => c.id), [history.changes[2]?.id]);
});

test("a group trigger belongs to groups only; the account's defaults change by version and apply to conversations without their own mode", async () => {
  const s = await setup();
  assert.throws(() => s.set.execute({ key: s.user, targetLabel: "Đạt", change: { groupTrigger: "needs_answer" }, version: null, by: "cli" }), SendPolicyInvalidError);
  s.set.execute({ key: s.group, targetLabel: "Gia đình", change: { groupTrigger: "needs_answer" }, version: null, by: "cli" });
  assert.deepEqual([s.get.execute(s.group).mode, s.get.execute(s.group).groupTrigger, s.get.execute(s.group).isExplicitTrigger], ["draft_only", "needs_answer", true]);

  const setDefaults = new SetSendPolicyDefaultUseCase(s.db, s.now);
  const input = { accountId: s.accountId, version: 1, userMode: "auto_send" as const, groupMode: "blocked" as const, groupTrigger: "mention_only" as const, by: "owner_ui" as const };
  assert.throws(() => setDefaults.execute(input), SendPolicyInvalidError, "no defaults row before the import");
  assert.equal(new CreateSendPolicyDefaultUseCase(s.db, s.now).execute({ accountId: s.accountId, allowlistImportHash: null, allowed: [] }), true);
  assert.equal(new CreateSendPolicyDefaultUseCase(s.db, s.now).execute({ accountId: s.accountId, allowlistImportHash: null, allowed: [] }), false, "once");
  assert.throws(() => setDefaults.execute({ ...input, version: 4 }), SendPolicyConflictError);
  assert.equal(setDefaults.execute(input).version, 2);
  assert.equal(s.get.execute(s.user).mode, "auto_send");
  assert.deepEqual([s.get.execute(s.group).mode, s.get.execute(s.group).groupTrigger], ["blocked", "needs_answer"], "its own trigger stays");
  const policyOf = s.get.forAccount(s.accountId);
  assert.equal(policyOf("user", FRIEND_A).mode, "auto_send");
  assert.equal(ListSendPolicyChangesUseCase.execute(s.db, s.accountId, 1, null).changes[0]?.subject, "send_policy_defaults");
});

test("a row reset to the defaults and created again starts above its old versions: a stale tab holding the old version cannot undo the new Chặn (review nit 4)", async () => {
  const s = await setup();
  s.set.execute({ key: s.user, targetLabel: "Đạt", change: { mode: "auto_send" }, version: null, by: "owner_ui" });
  // tab A read version 1 (Cho phép); tab B resets the row, then sets Chặn
  s.set.execute({ key: s.user, targetLabel: "Đạt", change: { mode: null }, version: 1, by: "owner_ui" });
  const blocked = s.set.execute({ key: s.user, targetLabel: "Đạt", change: { mode: "blocked" }, version: null, by: "owner_ui" });
  assert.equal(blocked.policy?.version, 3, "two changes recorded before: the new row starts at 3");
  assert.throws(() => s.set.execute({ key: s.user, targetLabel: "Đạt", change: { mode: "auto_send" }, version: 1, by: "owner_ui" }), SendPolicyConflictError);
  assert.equal(s.get.execute(s.user).mode, "blocked");
});
