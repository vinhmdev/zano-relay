import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseAdapter, type Db } from "../../src/core/database/database_adapter.ts";
import { MigrationAdapter } from "../../src/core/database/migration_adapter.ts";

export function memoryDb(): Db {
  const db = DatabaseAdapter.openDatabase(":memory:");
  MigrationAdapter.migrate(db);
  return db;
}

export function tempDir(prefix = "pz-test-"): { dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

export function count(db: Db, table: string, where = "1=1", ...params: Array<string | number | null>): number {
  return Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...params) as { n: number }).n);
}

export function one<T = Record<string, unknown>>(db: Db, sql: string, ...params: Array<string | number | null>): T {
  const row = db.prepare(sql).get(...params);
  if (!row) throw new Error(`no row for: ${sql}`);
  return row as T;
}

/** A clock that advances 1 ms per call, so updated_at differences are observable. */
export function tickingClock(start = 1_800_000_000_000): () => number {
  let t = start;
  return () => ++t;
}
