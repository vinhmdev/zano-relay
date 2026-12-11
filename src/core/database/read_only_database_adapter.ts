import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { DatabaseAdapter, type Db } from "./database_adapter.ts";

/** How the file is read: `shared` = a normal `mode=ro` connection; `snapshot` = `immutable=1`, re-opened when the file changes. */
export type ReadOnlyDatabaseMode = "shared" | "snapshot";

/** What a read sees now. `isMissingRecentWrites`: a snapshot while -wal/-shm exist, so commits not yet checkpointed are invisible. */
export interface ReadOnlyDatabaseState {
  mode: ReadOnlyDatabaseMode;
  isMissingRecentWrites: boolean;
}

/** A warning for the log (the CLI passes its logger); called once each time reads start missing recent writes. */
export type ReadOnlyWarning = (message: string) => void;

const hasSideFiles = (file: string): boolean => fs.existsSync(`${file}-wal`) || fs.existsSync(`${file}-shm`);

/** Identity of the file's current content as far as stat can tell (a rewrite or a checkpoint changes it). */
function stampOf(file: string): string {
  const s = fs.statSync(file);
  return `${s.ino}:${s.size}:${s.mtimeMs}`;
}

/** A `mode=ro` connection that has really read the schema (a reader that cannot create -shm fails here, not later). */
function openShared(file: string): Db {
  const db = DatabaseAdapter.openReadOnlyConnection(file);
  try {
    db.prepare("SELECT COUNT(*) FROM sqlite_master").get();
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

function openSnapshot(file: string): Db {
  return new DatabaseSync(`${pathToFileURL(path.resolve(file)).href}?mode=ro&immutable=1`, { readOnly: true });
}

/**
 * A long-lived read-only view of a database for `mcp --read-only`; nothing is ever written.
 *
 * Normally a `mode=ro` connection. A reader that may not create files next to the database (a sandboxed agent, a
 * read-only data dir) cannot open a WAL database that way while its -wal / -shm files are missing: SQLite needs the
 * -shm file and fails with "unable to open database file" / "attempt to write a readonly database". Only in that case
 * the file is opened with `immutable=1` (a snapshot: no locks, no side files). The same fallback applies when the side
 * files exist but this reader cannot open them (their permissions); then the snapshot misses what is still in -wal, which
 * `state()` reports and the warning callback logs, once each time it starts.
 *
 * Why a snapshot is safe enough here: SQLite removes -wal and -shm when the last connection closes after it has
 * checkpointed every committed transaction into the main file, so missing side files mean nobody has the database open
 * and the file alone holds the complete archive. A writer that starts later (the daemon) first creates the side files,
 * writes to -wal, and changes the main file only when it checkpoints. `current()` runs before every use: once side files
 * exist it switches to a normal `mode=ro` connection (it can, since -shm now exists), and while they are missing it
 * re-opens the snapshot whenever the file's stat changes. What remains is one call already running at the moment a
 * checkpoint rewrites pages: since an immutable reader takes no lock, that statement may return inconsistent rows (some
 * pages from before the checkpoint, some from after) or fail with SQLITE_CORRUPT. The reader never writes, so the archive
 * cannot be harmed, and the next call re-opens and reads the new file.
 */
export class ReadOnlyDatabaseAdapter {
  private readonly file: string;
  private db: Db;
  private stamp: string | null;
  /** the connection replaced last; closed at the next switch, so a caller holding it during one call is not cut off */
  private retired: Db | null = null;
  private readonly warn: ReadOnlyWarning;
  /** the warning for the current episode of a snapshot with side files was logged */
  private warned = false;
  /** a snapshot read while -wal/-shm exist (they could not be opened) */
  private isMissingRecentWrites = false;
  mode: ReadOnlyDatabaseMode;

  private constructor(file: string, db: Db, mode: ReadOnlyDatabaseMode, warn: ReadOnlyWarning) {
    this.file = file;
    this.db = db;
    this.mode = mode;
    this.warn = warn;
    this.stamp = mode === "snapshot" ? stampOf(file) : null;
  }

  /** Open an existing database read-only; throws when the file does not exist or cannot be read at all. */
  static open(file: string, warn: ReadOnlyWarning = () => {}): ReadOnlyDatabaseAdapter {
    if (!fs.existsSync(file)) throw new Error(`${file} không tồn tại`);
    let adapter: ReadOnlyDatabaseAdapter;
    try {
      adapter = new ReadOnlyDatabaseAdapter(file, openShared(file), "shared", warn);
    } catch (err) {
      // this reader cannot create (or open) the side files: read the file alone (see the class comment)
      adapter = new ReadOnlyDatabaseAdapter(file, openSnapshot(file), "snapshot", warn);
      adapter.noteSideFiles(err);
    }
    return adapter;
  }

  /** The connection to use now; in snapshot mode it first follows the file (see the class comment). */
  current(): Db {
    if (this.mode === "shared") return this.db;
    if (hasSideFiles(this.file)) {
      try {
        this.replace(openShared(this.file), "shared");
        this.noteSideFiles(null);
        return this.db;
      } catch (err) {
        // the side files exist but this reader cannot open them (or a writer's -shm is not ready yet): keep the snapshot
        this.noteSideFiles(err);
      }
    } else {
      this.noteSideFiles(null);
    }
    const stamp = stampOf(this.file);
    if (stamp !== this.stamp) this.replace(openSnapshot(this.file), "snapshot", stamp);
    return this.db;
  }

  /** The mode of the last `current()`, and whether those reads miss commits still in -wal. */
  state(): ReadOnlyDatabaseState {
    return { mode: this.mode, isMissingRecentWrites: this.isMissingRecentWrites };
  }

  /** After a failed or skipped switch to shared: snapshot reads miss recent writes exactly while side files exist; warn once per episode. */
  private noteSideFiles(err: unknown): void {
    this.isMissingRecentWrites = this.mode === "snapshot" && err !== null && hasSideFiles(this.file);
    if (!this.isMissingRecentWrites) {
      this.warned = false;
      return;
    }
    if (this.warned) return;
    this.warned = true;
    this.warn(`DB đang đọc dạng ảnh chụp (immutable) trong khi có file -wal/-shm mà tiến trình này không mở được (${(err as Error).message}): `
      + "tin daemon vừa nhận còn nằm trong -wal sẽ không thấy cho tới khi được checkpoint vào file DB. Cho tiến trình này quyền đọc/ghi -wal, -shm (hoặc thư mục dữ liệu).");
  }

  close(): void {
    this.retired?.close();
    this.retired = null;
    this.db.close();
  }

  private replace(db: Db, mode: ReadOnlyDatabaseMode, stamp: string | null = null): void {
    this.retired?.close();
    this.retired = this.db;
    this.db = db;
    this.mode = mode;
    this.stamp = stamp;
  }
}
