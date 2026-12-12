import { test } from "node:test";
import assert from "node:assert/strict";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { ContactMapper } from "../../../../../../src/domains/directory/contacts/index.ts";
import { SaveAccountUseCase } from "../../../../../../src/domains/identity/account/index.ts";
import { ImportAllowlistUseCase } from "../../../../../../src/domains/messaging/outbound/usecases/import_allowlist_usecase.ts";
import { GetSendPolicyDefaultUseCase, GetSendPolicyUseCase } from "../../../../../../src/domains/messaging/send_policies/index.ts";
import { ListSendPolicyChangesUseCase } from "../../../../../../src/domains/messaging/send_policies/usecases/list_send_policy_changes_usecase.ts";
import { FRIEND_A, FRIEND_B, GROUP_ID, SELF_PROFILE } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { count, memoryDb } from "../../../../../support/database_fixture.ts";
import { seedArchive } from "../../../../../support/mcp_fixture.ts";

function logger() {
  const lines: string[] = [];
  return { lines, log: LoggerAdapter.createLogger("debug", (l) => lines.push(l)) };
}

test("the live config's allowlist (a name, a group name, a thread id, one unknown) is imported once as Cho phép; groups get needs_answer; the rest keeps the defaults", async () => {
  const db = memoryDb();
  const accountId = await seedArchive(db);
  const { lines, log } = logger();
  const allowlist = ["Nguyễn Văn Đạt", "Gia đình 🏡", FRIEND_B, "Không Ai Cả"];
  assert.equal(new ImportAllowlistUseCase(db, log, allowlist).execute(accountId), true);
  const policy = new GetSendPolicyUseCase(db).forAccount(accountId);
  assert.deepEqual([policy("user", FRIEND_A).mode, policy("user", FRIEND_B).mode], ["auto_send", "auto_send"]);
  assert.deepEqual([policy("group", GROUP_ID).mode, policy("group", GROUP_ID).groupTrigger], ["auto_send", "needs_answer"]);
  assert.deepEqual([policy("group", "4001000000000000502").mode, policy("group", "4001000000000000502").groupTrigger], ["draft_only", "mention_only"]);
  const d = GetSendPolicyDefaultUseCase.execute(db, accountId);
  assert.equal(d?.allowlistImportHash, ImportAllowlistUseCase.hash(allowlist));
  assert.equal(d?.updatedBy, "import");
  assert.ok(lines.some((l) => l.includes("Đã nhập send.allowlist một lần: 3 hội thoại thành Cho phép")), lines.join("\n"));
  assert.ok(lines.some((l) => l.includes('không tìm thấy hội thoại cho "Không Ai Cả"')));
  assert.equal(ListSendPolicyChangesUseCase.execute(db, accountId, 10, null).changes.filter((c) => c.changedBy === "import").length, 4, "defaults + 3 rows");

  // idempotent: a second process, or the same allowlist again, writes nothing
  assert.equal(new ImportAllowlistUseCase(db, log, allowlist).execute(accountId), true);
  assert.equal(count(db, "conversation_policies"), 3);
  // the owner changes a mode afterwards; an edited allowlist is ignored with one warning per process
  const before = lines.length;
  new ImportAllowlistUseCase(db, log, [...allowlist, "Trần Thị Bích"]).execute(accountId);
  new ImportAllowlistUseCase(db, log, [...allowlist, "Trần Thị Bích"]).execute(accountId);
  assert.equal(lines.slice(before).filter((l) => l.includes("send.allowlist trong config không còn được đọc")).length, 1);
  assert.equal(count(db, "conversation_policies"), 3);
});

test("an empty allowlist still records the defaults; an account with no conversation yet and an unresolved entry waits for a later call", async () => {
  const db = memoryDb();
  const { log } = logger();
  const accountId = new SaveAccountUseCase(db).upsertAccount(ContactMapper.fromUser(SELF_PROFILE, "self"), true);
  assert.equal(new ImportAllowlistUseCase(db, log, ["Nguyễn Văn Đạt"]).execute(accountId), false, "nothing synced yet: try again later");
  assert.equal(GetSendPolicyDefaultUseCase.execute(db, accountId), null);
  assert.equal(new ImportAllowlistUseCase(db, log, []).execute(accountId), true);
  assert.equal(GetSendPolicyDefaultUseCase.execute(db, accountId)?.allowlistImportHash, null);
  assert.equal(count(db, "conversation_policies"), 0);
  assert.equal(ImportAllowlistUseCase.hash(["  ", ""]), null);
  assert.equal(ImportAllowlistUseCase.hash([" a "]), ImportAllowlistUseCase.hash(["a"]), "entries as written, trimmed");
});
