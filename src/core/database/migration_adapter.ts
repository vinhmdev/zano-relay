import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "./database_adapter.ts";

/** migrations/ sits at the package root; this file is src/core/database/ or dist/core/database/, three levels down. */
const DEFAULT_MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../migrations");

export interface Migration {
  version: number;
  name: string;
  sql: string;
  checksum: string;
}

export interface MigrationStatus {
  version: number;
  name: string;
  applied: boolean;
  appliedAt: number | null;
  checksumOk: boolean;
}

const tag = (m: { version: number; name: string }): string => `${String(m.version).padStart(4, "0")}_${m.name}`;

const FILE_RE = /^(\d{4})_([a-z0-9_]+)\.sql$/;

/**
 * Earlier checksums of applied migrations whose files later changed in a comment only (ADR-0006: the product name in
 * 0001 line 1 and 0003 line 13; the phone sync range ADR renumbered 0008 → 0009 in line 1 of 0008, 0009 and 0010). A
 * database whose `schema_migrations` row holds one of these is treated as holding the current checksum; the row is
 * left as it is, so an older build opening the same database still accepts it. Only an exact sha256 listed here passes; any other difference is refused as before.
 */
const SUPERSEDED_CHECKSUMS: Readonly<Record<number, readonly string[]>> = {
  1: ["d9deabb94c0963bb8d40c62d33a94ebc83f3fc2d8bda4cd280304aff4c33b849"],
  3: ["e991bc3740c5e14491092786c161e1a84d7bec0c863ec94521719a0ff00b4f6c"],
  8: ["cdce2eeae8ce1ebabc599e516533eb47b8175af9ab9c477a3c5a87cb7deffe0f"],
  9: ["99a4c1bfec8123019055ca345ed82eedb62dfa7a8f34cfdb765ede4d1f7fd001"],
  10: ["3d81c24d4b30989651c8137b3b78a938e647e728319d9394a1873d95c4b9cfac"],
};

/** The stored checksum matches the file: equal, or an earlier checksum of the same version listed above. */
const checksumMatches = (m: Migration, stored: string): boolean =>
  stored === m.checksum || (SUPERSEDED_CHECKSUMS[m.version]?.includes(stored) ?? false);

/**
 * First-line directive for a migration that rebuilds a table referenced by foreign keys
 * (https://sqlite.org/lang_altertable.html#otheralter): foreign_keys is switched OFF around its
 * transaction (it cannot be changed inside one), PRAGMA foreign_key_check must come back empty
 * before COMMIT, and the previous setting is restored afterwards.
 */
const FOREIGN_KEYS_OFF = /^--\s*migrate:\s*foreign_keys=off\s*$/;

const wantsForeignKeysOff = (m: Migration): boolean => FOREIGN_KEYS_OFF.test(m.sql.split("\n", 1)[0] ?? "");

function loadMigrations(dir: string = DEFAULT_MIGRATIONS_DIR): Migration[] {
  const files = fs.readdirSync(dir).filter((f) => FILE_RE.test(f)).sort();
  const seen = new Set<number>();
  return files.map((file) => {
    const m = FILE_RE.exec(file);
    if (!m) throw new Error(`bad migration name ${file}`);
    const version = Number(m[1]);
    if (seen.has(version)) throw new Error(`duplicate migration version ${version}`);
    seen.add(version);
    const sql = fs.readFileSync(path.join(dir, file), "utf8");
    return { version, name: m[2] ?? file, sql, checksum: createHash("sha256").update(sql).digest("hex") };
  });
}

function ensureTable(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version    INTEGER PRIMARY KEY,
    name       TEXT    NOT NULL,
    checksum   TEXT    NOT NULL,
    applied_at INTEGER NOT NULL
  ) STRICT`);
}

interface AppliedRow { version: number; name: string; checksum: string; applied_at: number }

function applied(db: Db): Map<number, AppliedRow> {
  const rows = db.prepare("SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version").all() as unknown as AppliedRow[];
  return new Map(rows.map((r) => [r.version, r]));
}

/**
 * Apply every pending migration, each in its own transaction together with its
 * schema_migrations row. Re-running is a no-op. An already-applied migration whose
 * file changed is refused (checksum mismatch) instead of silently diverging, unless the stored checksum is a listed
 * earlier one of that version (SUPERSEDED_CHECKSUMS).
 * Safe when several processes start on a fresh database at once: whether a version is
 * applied is re-checked inside BEGIN IMMEDIATE (which holds the write lock), so only one
 * process applies it and the others skip it.
 */
function migrate(db: Db, migrations: Migration[] = loadMigrations(), now: () => number = Date.now): number[] {
  ensureTable(db);
  const checkChecksum = (m: Migration, row: { checksum: string } | undefined) => {
    if (row && !checksumMatches(m, row.checksum)) {
      throw new Error(`Migration ${tag(m)} đã chạy nhưng file bị sửa (checksum khác). Hãy tạo migration mới thay vì sửa file cũ.`);
    }
  };
  const done = applied(db);
  for (const m of migrations) checkChecksum(m, done.get(m.version));
  const newly: number[] = [];
  for (const m of migrations) {
    if (done.has(m.version)) continue;
    const fkOff = wantsForeignKeysOff(m);
    const fkWasOn = fkOff && Number((db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys) === 1;
    if (fkOff) db.exec("PRAGMA foreign_keys = OFF");
    db.exec("BEGIN IMMEDIATE");
    try {
      const row = db.prepare("SELECT checksum FROM schema_migrations WHERE version = ?").get(m.version) as { checksum: string } | undefined;
      if (row) {
        // another process applied it between our read and taking the write lock
        checkChecksum(m, row);
        db.exec("COMMIT");
        continue;
      }
      db.exec(m.sql);
      if (fkOff) {
        const broken = db.prepare("PRAGMA foreign_key_check").all();
        if (broken.length > 0) throw new Error(`foreign_key_check: ${broken.length} dòng vi phạm khoá ngoại, vd. ${JSON.stringify(broken[0])}`);
      }
      db.prepare("INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)").run(m.version, m.name, m.checksum, now());
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw new Error(`Migration ${tag(m)} thất bại: ${(err as Error).message}`, { cause: err });
    } finally {
      if (fkWasOn) db.exec("PRAGMA foreign_keys = ON");
    }
    newly.push(m.version);
  }
  return newly;
}

function migrationStatus(db: Db, migrations: Migration[] = loadMigrations()): MigrationStatus[] {
  ensureTable(db);
  const done = applied(db);
  return migrations.map((m) => {
    const row = done.get(m.version);
    return { version: m.version, name: m.name, applied: !!row, appliedAt: row?.applied_at ?? null, checksumOk: !row || checksumMatches(m, row.checksum) };
  });
}

/**
 * The migrations a database still lacks, without writing anything (a read-only connection cannot create
 * schema_migrations). A database without that table lacks them all.
 */
function pendingMigrations(db: Db, migrations: Migration[] = loadMigrations()): Array<{ version: number; name: string }> {
  const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get() !== undefined;
  const done = hasTable ? applied(db) : new Map<number, AppliedRow>();
  return migrations.filter((m) => !done.has(m.version)).map((m) => ({ version: m.version, name: m.name }));
}

/** Versioned SQL migrations from migrations/NNNN_name.sql. */
export const MigrationAdapter = { loadMigrations, migrate, migrationStatus, pendingMigrations } as const;
