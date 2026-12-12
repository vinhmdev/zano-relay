import { test } from "node:test";
import assert from "node:assert/strict";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { ResolveAllowlistUseCase } from "../../../../../../src/domains/messaging/outbound/usecases/resolve_allowlist_usecase.ts";
import { ResetAllowlistBindingUseCase } from "../../../../../../src/domains/messaging/outbound/usecases/reset_allowlist_binding_usecase.ts";
import { ListAllowlistBindingsUseCase } from "../../../../../../src/domains/messaging/outbound/usecases/list_allowlist_bindings_usecase.ts";
import { memoryDb, one } from "../../../../../support/database_fixture.ts";
import { seedArchive } from "../../../../../support/mcp_fixture.ts";

const convId = (db: ReturnType<typeof memoryDb>, zaloThreadId: string) =>
  one<{ id: number }>(db, "SELECT id FROM conversations WHERE zalo_thread_id = ?", zaloThreadId).id;

test("a unique name is bound to its Zalo thread id once; a later rename by someone else does not move the permission (review important 3)", async () => {
  const db = memoryDb();
  await seedArchive(db);
  const lines: string[] = [];
  const log = { ...LoggerAdapter.silentLogger, info: (m: string) => { lines.push(m); } };
  const r = new ResolveAllowlistUseCase(db, log, ["Gia đình 🏡", "7001000000000000101"], () => 1234);
  const first = r.execute();
  assert.deepEqual([...first.zaloThreadIds].sort(), ["4001000000000000501", "7001000000000000101"]);
  assert.match(lines.join("\n"), /"Gia đình 🏡" → group 4001000000000000501, đã ghi cố định/);
  // someone renames another group to the allowlisted name: it is not allowed
  db.prepare("UPDATE chat_groups SET name = 'Gia đình 🏡' WHERE zalo_group_id = '4001000000000000502'").run();
  const after = r.execute();
  assert.equal(after.zaloThreadIds.has("4001000000000000502"), false);
  assert.ok(after.zaloThreadIds.has("4001000000000000501"));
});

test("the binding is stored, so a NEW process (every MCP stdio session) keeps it after a rename; reset binds again (review round 2, plausible 1)", async () => {
  const db = memoryDb();
  await seedArchive(db);
  const log = LoggerAdapter.silentLogger;
  new ResolveAllowlistUseCase(db, log, ["Gia đình 🏡"], () => 1234).execute();
  assert.deepEqual({ ...one<Record<string, unknown>>(db, "SELECT entry, thread_type, zalo_thread_id, bound_name, bound_at FROM allowlist_bindings") },
    { entry: "Gia đình 🏡", thread_type: "group", zalo_thread_id: "4001000000000000501", bound_name: "Gia đình 🏡", bound_at: 1234 });
  // the real group is renamed, another takes its old name: a fresh resolver (new process) still targets the bound id
  db.prepare("UPDATE chat_groups SET name = 'Nhà' WHERE zalo_group_id = '4001000000000000501'").run();
  db.prepare("UPDATE chat_groups SET name = 'Gia đình 🏡' WHERE zalo_group_id = '4001000000000000502'").run();
  const fresh = new ResolveAllowlistUseCase(db, log, ["Gia đình 🏡"]).execute();
  assert.deepEqual([...fresh.zaloThreadIds], ["4001000000000000501"]);
  // visible: the configured entry with its binding, and a stale binding no longer in the config
  const shown = ListAllowlistBindingsUseCase.execute(db, ["Gia đình 🏡", "7001000000000000101"]);
  assert.deepEqual(shown.entries.map((e) => [e.entry, e.kind, e.binding?.zaloThreadId ?? null]),
    [["Gia đình 🏡", "name", "4001000000000000501"], ["7001000000000000101", "zalo_thread_id", null]]);
  assert.deepEqual(ListAllowlistBindingsUseCase.execute(db, []).unused.map((b) => b.entry), ["Gia đình 🏡"]);
  // reset: the owner re-binds on purpose, and the name now resolves to what has it today
  assert.equal(ResetAllowlistBindingUseCase.execute(db, " Gia đình 🏡 "), 1);
  assert.deepEqual([...new ResolveAllowlistUseCase(db, log, ["Gia đình 🏡"]).execute().zaloThreadIds], ["4001000000000000502"]);
  assert.equal(ResetAllowlistBindingUseCase.execute(db, null), 1);
});

test("a padded entry binds under its trimmed text, the same key an unpadded entry reads (polish nit 2)", async () => {
  const db = memoryDb();
  await seedArchive(db);
  new ResolveAllowlistUseCase(db, LoggerAdapter.silentLogger, ["  Gia đình 🏡  "], () => 1).execute();
  assert.deepEqual(db.prepare("SELECT entry FROM allowlist_bindings").all().map((r) => r.entry), ["Gia đình 🏡"]);
  assert.equal(ListAllowlistBindingsUseCase.execute(db, ["Gia đình 🏡"]).entries[0]?.binding?.zaloThreadId, "4001000000000000501");
});

test("a digits entry is a Zalo thread id only: a local conversation_id never matches (review round 2, important 2)", async () => {
  const db = memoryDb();
  await seedArchive(db);
  const local = String(convId(db, "4001000000000000501"));
  const t = new ResolveAllowlistUseCase(db, LoggerAdapter.silentLogger, [local]).execute();
  assert.deepEqual([...t.zaloThreadIds], [local]);
  assert.equal(t.zaloThreadIds.has("4001000000000000501"), false);
});

test("a name two conversations share is never accepted; a user:/group: prefix narrows it", async () => {
  const db = memoryDb();
  await seedArchive(db);
  db.prepare("UPDATE users SET display_name = 'Nguyễn Văn Đạt' WHERE zalo_uid = '7001000000000000102'").run();
  const warnings: string[] = [];
  const log = { ...LoggerAdapter.silentLogger, warn: (m: string) => { warnings.push(m); } };
  const t = new ResolveAllowlistUseCase(db, log, ["nguyen van dat"]).execute();
  assert.equal(t.zaloThreadIds.size, 0);
  assert.match(warnings.join("\n"), /2 hội thoại trùng tên/);
  assert.equal(one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM allowlist_bindings").n, 0, "nothing is bound while ambiguous");
  // a group and a contact with the same name: the prefix picks the thread type
  db.prepare("UPDATE chat_groups SET name = 'Đội bóng' WHERE zalo_group_id = '4001000000000000502'").run();
  db.prepare("UPDATE users SET display_name = 'Đội bóng' WHERE zalo_uid = '7001000000000000102'").run();
  assert.equal(new ResolveAllowlistUseCase(db, log, ["Đội bóng"]).execute().zaloThreadIds.size, 0);
  const g = new ResolveAllowlistUseCase(db, log, ["group:Đội bóng"]).execute();
  assert.deepEqual([...g.zaloThreadIds], ["4001000000000000502"]);
});
