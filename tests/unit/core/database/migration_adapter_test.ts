import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseAdapter } from "../../../../src/core/database/database_adapter.ts";
import { MigrationAdapter } from "../../../../src/core/database/migration_adapter.ts";
import { PrivateFileAdapter } from "../../../../src/core/filesystem/private_file_adapter.ts";
import { tempDir } from "../../../support/database_fixture.ts";

const { openDatabase, pragma } = DatabaseAdapter;
const { loadMigrations, migrate, migrationStatus } = MigrationAdapter;
const { fileMode } = PrivateFileAdapter;

const names = (db: ReturnType<typeof openDatabase>, type: string): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = ? ORDER BY name").all(type) as Array<{ name: string }>).map((r) => r.name);

test("fresh database migrates to the latest version; re-run is a no-op", () => {
  const { dir, cleanup } = tempDir();
  try {
    const file = path.join(dir, "nested", "t.db");
    const db = openDatabase(file);
    const all = loadMigrations();
    assert.ok(all.length >= 1);
    assert.deepEqual(migrate(db), all.map((m) => m.version));
    assert.deepEqual(migrate(db), []);
    assert.equal(Number((db.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get() as { n: number }).n), all.length);
    assert.ok(migrationStatus(db).every((s) => s.applied && s.checksumOk));
    // a fresh database stores the current checksums, never a superseded one
    assert.deepEqual(db.prepare("SELECT version, checksum FROM schema_migrations ORDER BY version").all().map((r) => ({ ...r })),
      all.map((m) => ({ version: m.version, checksum: m.checksum })));
    db.close();
    // reopen: still nothing to do
    const db2 = openDatabase(file);
    assert.deepEqual(migrate(db2), []);
    db2.close();
  } finally {
    cleanup();
  }
});

test("schema has every table, index and FTS trigger", () => {
  const db = openDatabase(":memory:");
  migrate(db);
  const tables = names(db, "table");
  for (const t of ["accounts", "users", "chat_groups", "group_members", "conversations", "messages", "attachments", "message_mentions",
    "reactions", "message_events", "zalo_events", "sync_state", "sync_runs", "schema_migrations", "messages_fts", "send_attempts", "listener_leases",
    "media_files", "pacing_slots", "allowlist_bindings", "notification_batches", "webhook_deliveries", "session_incidents", "login_unavailable_streak"]) {
    assert.ok(tables.includes(t), `missing table ${t}`);
  }
  const indexes = names(db, "index");
  for (const i of ["ix_messages_conversation_sent", "ix_messages_sender_sent", "ix_messages_account_sent", "ix_messages_cli",
    "ix_messages_quote", "ix_reactions_message", "ix_conversations_account_last", "ix_group_members_user"]) {
    assert.ok(indexes.includes(i), `missing index ${i}`);
  }
  assert.deepEqual(names(db, "trigger"), ["messages_fts_ad", "messages_fts_ai", "messages_fts_au"]);
  // reply linking (MessageRepository.linkMessage) looks up by quote_msg_id on every upsert (review #3)
  const plan = JSON.stringify(db.prepare("EXPLAIN QUERY PLAN UPDATE messages SET reply_to_message_id = 1 WHERE account_id = 1 AND quote_msg_id = 'x' AND reply_to_message_id IS NULL AND id <> 1").all());
  assert.match(plan, /ix_messages_quote/);
  const fts = (db.prepare("SELECT sql FROM sqlite_master WHERE name = 'messages_fts'").get() as { sql: string }).sql;
  assert.match(fts, /unicode61 remove_diacritics 2/);
  // unique keys used by the upserts
  const uniq = (table: string) => (db.prepare(`PRAGMA index_list(${table})`).all() as Array<{ unique: number; origin: string }>).filter((x) => x.unique === 1).length;
  for (const t of ["accounts", "users", "chat_groups", "group_members", "conversations", "messages", "attachments", "reactions", "message_events", "zalo_events"]) {
    assert.ok(uniq(t) >= 1, `no UNIQUE key on ${t}`);
  }
  // foreign keys declared
  const fks = db.prepare("PRAGMA foreign_key_list(messages)").all() as Array<{ table: string; on_delete: string }>;
  assert.ok(fks.some((f) => f.table === "conversations" && f.on_delete === "CASCADE"));
  assert.ok(fks.some((f) => f.table === "users" && f.on_delete === "SET NULL"));
  db.close();
});

test("pragmas: WAL, foreign_keys, busy_timeout, synchronous=NORMAL; files are 0600 and dir 0700", () => {
  const { dir, cleanup } = tempDir();
  try {
    const dataDir = path.join(dir, "data");
    const file = path.join(dataDir, "p.db");
    const db = openDatabase(file);
    migrate(db);
    assert.equal(pragma(db, "journal_mode"), "wal");
    assert.equal(Number(pragma(db, "foreign_keys")), 1);
    assert.equal(Number(pragma(db, "busy_timeout")), 5000);
    assert.equal(Number(pragma(db, "synchronous")), 1);
    assert.equal(fileMode(file), "0600");
    assert.equal(fileMode(dataDir), "0700");
    db.close();
  } finally {
    cleanup();
  }
});

test("0003 renames send actions to the tool names on an existing database and binds allowlist names (review round 2, plausible 1/3)", () => {
  const db = openDatabase(":memory:");
  const ms = loadMigrations();
  migrate(db, ms.filter((m) => m.version <= 2));
  db.prepare("INSERT INTO accounts (id, zalo_uid, created_at, updated_at) VALUES (1, '7001', 0, 0)").run();
  const insert = (action: string) => db.prepare(
    "INSERT INTO send_attempts (account_id, action, status, request_json, pid, created_at) VALUES (1, ?, 'dry_run', '{}', 1, 0)").run(action);
  for (const a of ["send_message", "react", "mark_read", "undo_message"]) insert(a);
  assert.deepEqual(migrate(db, ms.filter((m) => m.version <= 3)), [3]);
  assert.deepEqual((db.prepare("SELECT action FROM send_attempts ORDER BY id").all() as Array<{ action: string }>).map((r) => r.action),
    ["send_message", "react_to_message", "mark_conversation_read", "undo_message"]);
  // the old names are no longer accepted; the rebuilt table kept its index
  assert.throws(() => insert("react"), /CHECK constraint failed/);
  assert.ok(names(db, "index").includes("ix_send_attempts_account_created"));
  // one binding per allowlist entry, gone with its account
  db.prepare("INSERT INTO allowlist_bindings (entry, account_id, thread_type, zalo_thread_id, bound_name, bound_at) VALUES ('Nhà', 1, 'group', '4001', 'Nhà', 0)").run();
  assert.throws(() => db.prepare("INSERT INTO allowlist_bindings (entry, account_id, thread_type, zalo_thread_id, bound_name, bound_at) VALUES ('Nhà', 1, 'user', '7002', 'Nhà', 0)").run(), /UNIQUE|PRIMARY/);
  db.prepare("DELETE FROM accounts WHERE id = 1").run();
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM allowlist_bindings").get() as { n: number }).n, 0);
  db.close();
});

test("an edited, already-applied migration is refused (checksum)", () => {
  const db = openDatabase(":memory:");
  const ms = loadMigrations();
  migrate(db, ms);
  const tampered = ms.map((m, i) => (i === 0 ? { ...m, sql: m.sql + "\n-- edit", checksum: "deadbeef" } : m));
  assert.throws(() => migrate(db, tampered), /checksum/);
  assert.equal(migrationStatus(db, tampered)[0]?.checksumOk, false);
  db.close();
});

/** Checksums of 0001 and 0003 before the product rename, and of 0008-0010 before the phone sync range ADR became 0009. */
const EARLIER_CHECKSUMS: Readonly<Record<number, string>> = {
  1: "d9deabb94c0963bb8d40c62d33a94ebc83f3fc2d8bda4cd280304aff4c33b849",
  3: "e991bc3740c5e14491092786c161e1a84d7bec0c863ec94521719a0ff00b4f6c",
  8: "cdce2eeae8ce1ebabc599e516533eb47b8175af9ab9c477a3c5a87cb7deffe0f",
  9: "99a4c1bfec8123019055ca345ed82eedb62dfa7a8f34cfdb765ede4d1f7fd001",
  10: "3d81c24d4b30989651c8137b3b78a938e647e728319d9394a1873d95c4b9cfac",
};

test("comment-only edits of 0001, 0003 and 0008-0010: a database holding their earlier checksums starts normally; nothing else passes", () => {
  const db = openDatabase(":memory:");
  const ms = loadMigrations();
  migrate(db, ms);
  const earlier = EARLIER_CHECKSUMS;
  const setStored = (version: number, checksum: string) => db.prepare("UPDATE schema_migrations SET checksum = ? WHERE version = ?").run(checksum, version);
  for (const [v, sum] of Object.entries(earlier)) setStored(Number(v), sum);
  assert.deepEqual(migrate(db, ms), [], "accepted, nothing re-applied");
  assert.ok(migrationStatus(db, ms).every((s) => s.applied && s.checksumOk));
  // the stored row is left as it was (an older build opening this database still matches it)
  for (const v of [1, 10]) {
    assert.equal((db.prepare("SELECT checksum FROM schema_migrations WHERE version = ?").get(v) as { checksum: string }).checksum, earlier[v]);
  }
  // an earlier checksum only counts for its own version, and an unknown one is refused as before
  setStored(2, earlier[1] ?? "");
  assert.throws(() => migrate(db, ms), /0002_mcp_server đã chạy nhưng file bị sửa \(checksum khác\)/);
  setStored(2, ms[1]?.checksum ?? "");
  setStored(3, "0".repeat(64));
  assert.throws(() => migrate(db, ms), /0003_allowlist_bindings đã chạy nhưng file bị sửa \(checksum khác\)/);
  assert.equal(migrationStatus(db, ms)[2]?.checksumOk, false);
  db.close();
});

test("probe: a real edit of 0001, 0003 or 0008-0010 is refused on a database holding the earlier checksum (each earlier checksum is paired with the comment-only file)", () => {
  const ms = loadMigrations();
  for (const [v, sum] of Object.entries(EARLIER_CHECKSUMS)) {
    const version = Number(v);
    const db = openDatabase(":memory:");
    migrate(db, ms);
    db.prepare("UPDATE schema_migrations SET checksum = ? WHERE version = ?").run(sum, version);
    // the same version, edited for real after the comment-only edit: the file's checksum is no longer the paired one
    const edited = ms.map((m) => {
      if (m.version !== version) return m;
      const sql = `${m.sql}\nCREATE TABLE probe_edit_${version} (id INTEGER PRIMARY KEY) STRICT;\n`;
      return { ...m, sql, checksum: createHash("sha256").update(sql).digest("hex") };
    });
    const tag = `${String(version).padStart(4, "0")}_${ms.find((m) => m.version === version)?.name ?? ""}`;
    assert.throws(() => migrate(db, edited), new RegExp(`${tag} đã chạy nhưng file bị sửa \\(checksum khác\\)`), `version ${version}`);
    assert.equal(migrationStatus(db, edited).find((s) => s.version === version)?.checksumOk, false);
    // the unedited file still opens it
    assert.deepEqual(migrate(db, ms), []);
    db.close();
  }
});

test("the current files of 0001, 0003 and 0008-0010 are the comment-only edits: their checksums differ from the listed earlier ones", () => {
  const ms = loadMigrations();
  for (const [v, sum] of Object.entries(EARLIER_CHECKSUMS)) {
    const m = ms.find((x) => x.version === Number(v));
    assert.ok(m, `migration ${v} exists`);
    assert.notEqual(m.checksum, sum);
  }
});

test("a failing migration rolls back completely", () => {
  const { dir, cleanup } = tempDir();
  try {
    fs.writeFileSync(path.join(dir, "0001_ok.sql"), "CREATE TABLE a (x INTEGER);");
    fs.writeFileSync(path.join(dir, "0002_bad.sql"), "CREATE TABLE b (x INTEGER); INSERT INTO nope VALUES (1);");
    const db = openDatabase(":memory:");
    assert.throws(() => migrate(db, loadMigrations(dir)), /0002_bad/);
    const tables = names(db, "table");
    assert.ok(tables.includes("a"));
    assert.ok(!tables.includes("b"), "partial migration must be rolled back");
    assert.deepEqual(migrationStatus(db, loadMigrations(dir)).map((s) => s.applied), [true, false]);
    db.close();
  } finally {
    cleanup();
  }
});

test("several processes starting on a brand-new database all succeed; 0001 is applied once (QA D2)", async () => {
  const { dir, cleanup } = tempDir();
  const child = path.resolve(import.meta.dirname, "../../../support/migrate_child_fixture.ts");
  const runOne = (file: string, startAt: number) => new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const p = spawn(process.execPath, [child, file, String(startAt)], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d: Buffer) => { out += d.toString(); });
    p.stderr.on("data", (d: Buffer) => { err += d.toString(); });
    p.on("close", (code) => resolve({ code, out, err }));
  });
  try {
    for (let round = 0; round < 3; round++) {
      const file = path.join(dir, `race-${round}.db`);
      const startAt = Date.now() + 400;
      const results = await Promise.all(Array.from({ length: 6 }, () => runOne(file, startAt)));
      for (const r of results) assert.equal(r.code, 0, r.err);
      const parsed = results.map((r) => JSON.parse(r.out) as { applied: number[]; hasMessages: number });
      assert.equal(parsed.filter((p) => p.applied.includes(1)).length, 1, "exactly one process applied 0001");
      assert.ok(parsed.every((p) => p.hasMessages === 1));
      const db = openDatabase(file);
      assert.equal(pragma(db, "journal_mode"), "wal");
      assert.equal(Number((db.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get() as { n: number }).n), loadMigrations().length);
      db.close();
    }
  } finally {
    cleanup();
  }
});

test("0006 rebuilds session_incidents: rows stored under 0005 are kept, and 'listener_kicked' is accepted (listener kicked)", () => {
  const db = openDatabase(":memory:");
  const all = loadMigrations();
  migrate(db, all.filter((m) => m.version <= 5));
  db.prepare("INSERT INTO session_incidents (reason, opened_at, resolved_at) VALUES ('kicked', 10, 20), ('login_unavailable', 30, NULL)").run();
  assert.throws(() => db.prepare("INSERT INTO session_incidents (reason, opened_at) VALUES ('listener_kicked', 40)").run(), /CHECK/);
  assert.deepEqual(migrate(db, all), all.filter((m) => m.version > 5).map((m) => m.version));
  const rows = db.prepare("SELECT id, reason, opened_at, resolved_at FROM session_incidents ORDER BY id").all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [{ id: 1, reason: "kicked", opened_at: 10, resolved_at: 20 }, { id: 2, reason: "login_unavailable", opened_at: 30, resolved_at: null }]);
  db.prepare("INSERT INTO session_incidents (reason, opened_at) VALUES ('listener_kicked', 40)").run();
  assert.throws(() => db.prepare("INSERT INTO session_incidents (reason, opened_at) VALUES ('nonsense', 50)").run(), /CHECK/);
  assert.deepEqual(names(db, "table").filter((t) => t.startsWith("session_incidents")), ["session_incidents"]);
  db.close();
});

test("0010 backfills a phone sync run's range from the request that started it; failed requests with no run stay without run_id (QA df55bfe N1)", () => {
  const db = openDatabase(":memory:");
  const all = loadMigrations();
  migrate(db, all.filter((m) => m.version <= 7));
  // shaped like the owner's database: requests 1-2 failed while the page's own 'Đồng bộ ngay' ran (no phone run),
  // request 3 (7 days, asked 10/12 17:23:53) started phone run #3 97 ms later, same page pid 98222
  const pid = 98222;
  const asked = 1_796_293_433_329 + 7 * 86_400_000;
  db.prepare("INSERT INTO accounts (id, zalo_uid, created_at, updated_at) VALUES (1, '7001', 0, 0)").run();
  const run = db.prepare("INSERT INTO sync_runs (id, account_id, command, status, started_at, finished_at, pid, phone_sync) VALUES (?, 1, 'sync', ?, ?, ?, ?, ?)");
  run.run(1, "done", asked - 6 * 60_000, asked - 5 * 60_000 + 30_000, pid, 0); // 'Đồng bộ ngay'
  run.run(2, "done", asked - 2 * 60_000, asked - 2 * 60_000 + 9_000, pid, 0);
  run.run(3, "done", asked + 97, asked + 95_000, pid, 1);
  // a tie: two requests of the same pid as close to run #4, so neither is taken
  run.run(4, "error", asked + 3_600_000 + 1_000, asked + 3_600_000 + 9_000, 4242, 1);
  // a phone run with no request at all (CLI `sync --phone-sync`)
  run.run(5, "done", asked + 7_200_000, asked + 7_260_000, 5151, 1);
  const request = db.prepare(`INSERT INTO phone_sync_requests (id, account_id, since_ms, status, run_by, requested_at, started_at, finished_at, pid, reason)
    VALUES (?, 1, ?, ?, 'ui', ?, ?, ?, ?, ?)`);
  const busy = `Một lượt đồng bộ khác đang chạy (pid ${pid}); không chạy chồng. Thử lại sau.`;
  request.run(1, asked - 5 * 60_000 - 7 * 86_400_000, "error", asked - 5 * 60_000, asked - 5 * 60_000, asked - 5 * 60_000 + 50, pid, busy);
  request.run(2, asked - 4 * 60_000 - 7 * 86_400_000, "error", asked - 4 * 60_000, asked - 4 * 60_000, asked - 4 * 60_000 + 50, pid, busy);
  request.run(3, 1_796_293_433_329, "done", asked, asked, asked + 95_100, pid, null);
  request.run(4, 0, "done", asked + 3_600_000, asked + 3_600_000, asked + 3_600_000 + 9_000, 4242, null);
  request.run(5, 0, "error", asked + 3_600_000, asked + 3_600_000, asked + 3_600_000 + 9_000, 4242, "x");

  migrate(db, all);
  const runs = db.prepare("SELECT id, phone_since_ms FROM sync_runs ORDER BY id").all().map((r) => ({ ...r }));
  assert.deepEqual(runs, [
    { id: 1, phone_since_ms: null }, { id: 2, phone_since_ms: null }, { id: 3, phone_since_ms: 1_796_293_433_329 },
    { id: 4, phone_since_ms: null }, { id: 5, phone_since_ms: null },
  ]);
  const requests = () => db.prepare("SELECT id, run_id FROM phone_sync_requests ORDER BY id").all().map((r) => ({ ...r }));
  const expected = [{ id: 1, run_id: null }, { id: 2, run_id: null }, { id: 3, run_id: 3 }, { id: 4, run_id: null }, { id: 5, run_id: null }];
  assert.deepEqual(requests(), expected);

  // idempotent: applying the file again changes nothing
  const backfill = all.find((m) => m.version === 10);
  assert.ok(backfill);
  db.exec(backfill.sql);
  assert.deepEqual(requests(), expected);
  assert.equal((db.prepare("SELECT phone_since_ms FROM sync_runs WHERE id = 3").get() as { phone_since_ms: number }).phone_since_ms, 1_796_293_433_329);
  db.close();
});

test("0015 gives every queued webhook row the target 'config' and keeps it; one notification may then go to several targets, once each", () => {
  const db = openDatabase(":memory:");
  const all = loadMigrations();
  migrate(db, all.filter((m) => m.version <= 14));
  db.prepare(`INSERT INTO webhook_deliveries (id, delivery_id, event, payload_json, status, attempts, next_attempt_at, last_http_status, last_error, created_at, updated_at, finished_at)
    VALUES (3, 'zalo.messages:9:1-2', 'zalo.messages', '{"a":1}', 'pending', 2, 50, 503, 'HTTP 503', 10, 20, NULL), (7, 'zalo.session_lost:1', 'zalo.session_lost', '{}', 'delivered', 1, 5, 200, NULL, 1, 2, 2)`).run();
  const before = db.prepare("SELECT * FROM webhook_deliveries ORDER BY id").all().map((r) => ({ ...r, target_id: "config" }));
  migrate(db, all);
  assert.deepEqual(db.prepare("SELECT * FROM webhook_deliveries ORDER BY id").all().map((r) => ({ ...r })), before);
  const insert = db.prepare("INSERT INTO webhook_deliveries (delivery_id, target_id, event, payload_json, status, next_attempt_at, created_at, updated_at) VALUES (?, ?, 'zalo.messages', '{}', 'pending', 0, 0, 0)");
  insert.run("zalo.messages:9:1-2@t-1", "t-1");
  assert.throws(() => insert.run("zalo.messages:9:1-2", "config"), /UNIQUE/);
  assert.ok(names(db, "index").includes("ix_webhook_deliveries_due"), "the index v0.1.1 polls with stays");
  assert.ok(names(db, "index").includes("ix_webhook_deliveries_target_due"));
  db.close();
});
