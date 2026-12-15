import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { FILE_MODE, PrivateFileAdapter } from "../filesystem/private_file_adapter.ts";

const { ensurePrivateDir, tightenFile } = PrivateFileAdapter;

export type Db = DatabaseSync;

export interface OpenOptions {
  /** Skip creating the file with 0600 (used for ":memory:"). */
  memory?: boolean;
  busyTimeoutMs?: number;
}

/**
 * Open (or create) the SQLite database with the pragmas the app relies on:
 *  - journal_mode=WAL      readers (stats/export) never block the listener's writes
 *  - synchronous=NORMAL    safe with WAL, far fewer fsyncs than FULL
 *  - foreign_keys=ON       SQLite defaults to OFF per connection
 *  - busy_timeout          wait instead of failing with SQLITE_BUSY when two commands overlap
 * The file (and its -wal/-shm siblings) are created/forced to mode 0600.
 */
function openDatabase(file: string, opts: OpenOptions = {}): Db {
  const memory = opts.memory ?? file === ":memory:";
  if (!memory) {
    ensurePrivateDir(path.dirname(file));
    if (!fs.existsSync(file)) fs.closeSync(fs.openSync(file, "a", FILE_MODE));
    tightenFile(file);
  }
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout = ${Math.trunc(opts.busyTimeoutMs ?? 5000)};`);
  db.exec("PRAGMA foreign_keys = ON;");
  if (!memory) enableWal(db, opts.busyTimeoutMs ?? 5000);
  db.exec("PRAGMA synchronous = NORMAL;");
  if (!memory) {
    tightenFile(`${file}-wal`);
    tightenFile(`${file}-shm`);
  }
  return db;
}

/**
 * Open an existing database read-only (nothing is migrated, no pragma is written), for a quick look at an instance's
 * database (`instances`, `instance status`). Throws when the file does not exist. No file is created either: a
 * read-only connection to a WAL database would create -wal / -shm and leave them behind (it cannot remove them on
 * close), so a database without them (nobody has it open) is opened as immutable, which reads the file alone; one that
 * has them (a process has it open) is opened normally read-only, through the files that are already there.
 */
function openReadOnlyDatabase(file: string, busyTimeoutMs = 2000): Db {
  if (!fs.existsSync(file)) throw new Error(`${file} không tồn tại`);
  const isOpenElsewhere = fs.existsSync(`${file}-wal`) || fs.existsSync(`${file}-shm`);
  const location = isOpenElsewhere ? file : `${pathToFileURL(path.resolve(file)).href}?immutable=1`;
  const db = new DatabaseSync(location, { readOnly: true });
  db.exec(`PRAGMA busy_timeout = ${Math.trunc(busyTimeoutMs)};`);
  return db;
}

/**
 * Open an existing database read-only (`file:…?mode=ro`) for a long-lived reader that must keep seeing what other
 * processes write (MCP `--read-only`). Nothing is migrated and no pragma is written; a write fails with SQLITE_READONLY.
 * Unlike openReadOnlyDatabase it is never immutable, because another process (the daemon) may write while it is open.
 * Like any SQLite reader of a WAL database it may create the -wal / -shm files when nobody has the database open.
 * Throws when the file does not exist.
 */
function openReadOnlyConnection(file: string, busyTimeoutMs = 5000): Db {
  if (!fs.existsSync(file)) throw new Error(`${file} không tồn tại`);
  const db = new DatabaseSync(`${pathToFileURL(path.resolve(file)).href}?mode=ro`, { readOnly: true });
  db.exec(`PRAGMA busy_timeout = ${Math.trunc(busyTimeoutMs)};`);
  return db;
}

/** SQLITE_BUSY / SQLITE_LOCKED (incl. extended codes) from node:sqlite. */
function isBusyError(err: unknown): boolean {
  if (!err || typeof err !== "object" || !("errcode" in err)) return false;
  const code = Number(err.errcode) & 0xff;
  return code === 5 || code === 6;
}

/**
 * The SQLite result codes one row's value can cause: STRICT datatype (SQLITE_CONSTRAINT_DATATYPE, 3091), NOT NULL (1299)
 * and CHECK (275). FOREIGN KEY, UNIQUE, PRIMARY KEY and TRIGGER are deliberately absent: the rows they refer to are made in
 * the same transaction, so they are never about one message's value; they mean the schema or our code is wrong for every message.
 */
const ROW_VALUE_CODES: ReadonlySet<number> = new Set([3091, 1299, 275]);
/**
 * What node:sqlite throws for a value it cannot bind (a Long object, an `undefined`) or read back (an integer beyond
 * 2^53 − 1). An `undefined` is our own bug when it is every message; the caller that counts refusals must stop on that.
 */
const NODE_VALUE_CODES: ReadonlySet<string> = new Set(["ERR_INVALID_ARG_TYPE", "ERR_INVALID_ARG_VALUE", "ERR_OUT_OF_RANGE"]);

/**
 * The error is about the one row being written: SQLite refused its value (STRICT datatype, NOT NULL, CHECK), or
 * node:sqlite could not bind or read one of its values. Writing the next row can succeed. Everything else (a foreign key,
 * a unique key, a trigger, disk full, locked, read-only, corrupt, I/O, a bug in our own code) is not, and must end the work.
 */
function isRowFault(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  if ("errcode" in err && typeof err.errcode === "number") return ROW_VALUE_CODES.has(err.errcode);
  return "code" in err && typeof err.code === "string" && NODE_VALUE_CODES.has(err.code);
}

/**
 * A row fault as a short label for a log line and a count: SQLite's own text (it names a table and a column, never a
 * value: "cannot store REAL value in INTEGER column messages.ttl") or the node error code. Never the stored content.
 */
function describeRowFault(err: unknown): string {
  if (err instanceof Error && "errcode" in err && typeof err.errcode === "number") return err.message;
  return err && typeof err === "object" && "code" in err && typeof err.code === "string" ? err.code : "lỗi dữ liệu";
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * `PRAGMA journal_mode = WAL` needs a brief exclusive lock and, unlike normal statements,
 * fails with SQLITE_BUSY at once instead of honouring busy_timeout. Two commands started
 * together on a brand-new database hit this, so retry with backoff up to `timeoutMs`.
 */
function enableWal(db: Db, timeoutMs: number): void {
  const deadline = Date.now() + timeoutMs;
  let wait = 5;
  for (;;) {
    try {
      const row = db.prepare("PRAGMA journal_mode = WAL").get() as { journal_mode?: string } | undefined;
      if (row?.journal_mode?.toLowerCase() === "wal") return;
      if (Date.now() >= deadline) throw new Error(`could not switch the database to WAL (journal_mode=${String(row?.journal_mode)})`);
    } catch (err) {
      if (!isBusyError(err) || Date.now() >= deadline) throw err;
    }
    sleepSync(wait);
    wait = Math.min(wait * 2, 200);
  }
}

/** Run fn inside BEGIN IMMEDIATE … COMMIT; rolls back on any throw. Not re-entrant. */
function transaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw err;
  }
}

function pragma(db: Db, name: string): unknown {
  const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown> | undefined;
  return row ? Object.values(row)[0] : undefined;
}

/** Row count of one table, for reports. The caller passes a table name it owns or was handed by its owner. */
function countRows(db: Db, table: string): number {
  if (!/^[a-z_]+$/.test(table)) throw new Error(`invalid table name ${table}`);
  return Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
}

/** SQLite access shared by every feature: open with the app pragmas, transactions, small helpers. */
export const DatabaseAdapter = { openDatabase, openReadOnlyDatabase, openReadOnlyConnection, transaction, isBusyError, isRowFault, describeRowFault, pragma, countRows } as const;
