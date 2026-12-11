import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseAdapter } from "../../../../src/core/database/database_adapter.ts";
import { ReadOnlyDatabaseAdapter } from "../../../../src/core/database/read_only_database_adapter.ts";
import { tempDir } from "../../../support/database_fixture.ts";

const rows = (db: ReturnType<ReadOnlyDatabaseAdapter["current"]>): number => (db.prepare("SELECT COUNT(*) AS n FROM t").get() as { n: number }).n;
const sideFiles = (file: string): string[] => ["-wal", "-shm"].filter((s) => fs.existsSync(file + s));

/** A WAL database with `n` rows in `t`, closed again (so SQLite removed its -wal and -shm). */
function seed(file: string, n: number): void {
  const rw = DatabaseAdapter.openDatabase(file);
  rw.exec("CREATE TABLE IF NOT EXISTS t (x TEXT)");
  const insert = rw.prepare("INSERT INTO t (x) VALUES (?)");
  for (let i = 0; i < n; i++) insert.run("x".repeat(200));
  rw.close();
}

test("a reader that may create the side files gets a normal mode=ro connection", () => {
  const { dir, cleanup } = tempDir();
  try {
    const file = path.join(dir, "a.db");
    seed(file, 3);
    const ro = ReadOnlyDatabaseAdapter.open(file);
    assert.equal(ro.mode, "shared");
    assert.equal(rows(ro.current()), 3);
    assert.throws(() => ro.current().exec("DELETE FROM t"), /readonly/i);
    ro.close();
    assert.throws(() => ReadOnlyDatabaseAdapter.open(path.join(dir, "missing.db")), /không tồn tại/);
  } finally {
    cleanup();
  }
});

test("QA F1: no -wal/-shm and a data dir the reader cannot write → an immutable snapshot that follows the file, then mode=ro once a writer runs", () => {
  const { dir, cleanup } = tempDir();
  const file = path.join(dir, "a.db");
  const lock = (): void => fs.chmodSync(dir, 0o500);
  const unlock = (): void => fs.chmodSync(dir, 0o700);
  try {
    seed(file, 3);
    assert.deepEqual(sideFiles(file), []);
    lock();
    // what QA saw: a plain mode=ro connection opens but cannot read (it needs to create -shm)
    const plain = DatabaseAdapter.openReadOnlyConnection(file);
    assert.throws(() => plain.prepare("SELECT COUNT(*) FROM t").get());
    plain.close();

    const ro = ReadOnlyDatabaseAdapter.open(file);
    try {
      assert.equal(ro.mode, "snapshot");
      assert.equal(rows(ro.current()), 3);
      assert.throws(() => ro.current().exec("DELETE FROM t"), /readonly/i);
      assert.deepEqual(sideFiles(file), [], "the snapshot creates nothing");

      // a writer ran and stopped (checkpointed, side files removed): the next call reads the new file
      unlock();
      seed(file, 40);
      lock();
      assert.equal(rows(ro.current()), 43);
      assert.equal(ro.mode, "snapshot");

      // a writer is running (its -wal/-shm exist): switch to a normal mode=ro connection and see its commits
      unlock();
      const rw = DatabaseAdapter.openDatabase(file);
      try {
        rw.exec("INSERT INTO t (x) VALUES ('live')");
        assert.ok(sideFiles(file).length > 0);
        lock();
        assert.equal(rows(ro.current()), 44);
        assert.equal(ro.mode, "shared");
        rw.exec("INSERT INTO t (x) VALUES ('live 2')");
        assert.equal(rows(ro.current()), 45);
      } finally {
        unlock();
        rw.close();
      }
    } finally {
      ro.close();
    }
  } finally {
    unlock();
    cleanup();
  }
});

test("review: -wal/-shm exist but this reader cannot open them → stays on the snapshot, says recent writes may be missing, warns once per episode", () => {
  const { dir, cleanup } = tempDir();
  const file = path.join(dir, "a.db");
  const lock = (): void => fs.chmodSync(dir, 0o500);
  const unlock = (): void => fs.chmodSync(dir, 0o700);
  const sides = (mode: number): void => { for (const s of ["-wal", "-shm"]) fs.chmodSync(file + s, mode); };
  const warnings: string[] = [];
  try {
    seed(file, 3);
    lock();
    const ro = ReadOnlyDatabaseAdapter.open(file, (m) => warnings.push(m));
    try {
      assert.deepEqual(ro.state(), { mode: "snapshot", isMissingRecentWrites: false });
      assert.equal(warnings.length, 0, "a snapshot with no writer is complete: no warning");

      // the reviewer's probe: a writer commits to -wal without checkpointing, then its side files become unreadable
      unlock();
      const rw = DatabaseAdapter.openDatabase(file);
      try {
        rw.exec("PRAGMA wal_autocheckpoint = 0");
        for (let i = 0; i < 5; i++) rw.exec("INSERT INTO t (x) VALUES ('in wal')");
        sides(0o000);
        lock();
        assert.equal(rows(ro.current()), 3, "the snapshot cannot see rows that are only in -wal");
        assert.deepEqual(ro.state(), { mode: "snapshot", isMissingRecentWrites: true });
        rows(ro.current());
        assert.equal(warnings.length, 1, `warned once, not on every call: ${JSON.stringify(warnings)}`);
        assert.match(warnings[0] ?? "", /-wal/);

        // the side files become readable again: shared, every committed row, no more warning
        unlock();
        sides(0o600);
        assert.equal(rows(ro.current()), 8);
        assert.deepEqual(ro.state(), { mode: "shared", isMissingRecentWrites: false });
        assert.equal(warnings.length, 1);
      } finally {
        unlock();
        sides(0o600);
        rw.close();
      }
    } finally {
      ro.close();
    }

    // the same at start-up: side files present but unreadable → snapshot with the warning, not a failure
    const rw = DatabaseAdapter.openDatabase(file);
    try {
      rw.exec("PRAGMA wal_autocheckpoint = 0");
      rw.exec("INSERT INTO t (x) VALUES ('in wal')");
      sides(0o000);
      lock();
      const late = ReadOnlyDatabaseAdapter.open(file, (m) => warnings.push(m));
      assert.deepEqual(late.state(), { mode: "snapshot", isMissingRecentWrites: true });
      assert.equal(warnings.length, 2);
      late.close();
    } finally {
      unlock();
      sides(0o600);
      rw.close();
    }
  } finally {
    unlock();
    cleanup();
  }
});
