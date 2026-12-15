import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { DatabaseAdapter } from "../../../../src/core/database/database_adapter.ts";

const { isRowFault, describeRowFault } = DatabaseAdapter;

function catchError(fn: () => void): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  assert.fail("expected error to be thrown");
}

describe("DatabaseAdapter.isRowFault and describeRowFault", () => {
  test("classifies a value-caused refusal (STRICT, NOT NULL, CHECK) and a bind/read error as a row fault, and a foreign key, unique, primary key or trigger error as not", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE parents (id INTEGER PRIMARY KEY) STRICT;
      CREATE TABLE items (
        id INTEGER PRIMARY KEY,
        parent_id INTEGER REFERENCES parents(id),
        code TEXT NOT NULL UNIQUE,
        n INTEGER NOT NULL CHECK (n >= 0)
      ) STRICT;
      INSERT INTO parents (id) VALUES (1);
      INSERT INTO items (parent_id, code, n) VALUES (1, 'a', 1);
    `);

    const strictReal = catchError(() => db.prepare("INSERT INTO items (parent_id, code, n) VALUES (1, 'b', ?)").run(18446744073709552000));
    assert.equal(isRowFault(strictReal), true);
    assert.match(describeRowFault(strictReal), /cannot store REAL value in INTEGER column items\.n/);

    const notNull = catchError(() => db.prepare("INSERT INTO items (parent_id, code, n) VALUES (1, ?, 1)").run(null));
    assert.equal(isRowFault(notNull), true);
    assert.match(describeRowFault(notNull), /NOT NULL constraint failed/);

    const checkFail = catchError(() => db.prepare("INSERT INTO items (parent_id, code, n) VALUES (1, 'c', ?)").run(-5));
    assert.equal(isRowFault(checkFail), true);
    assert.match(describeRowFault(checkFail), /CHECK constraint failed/);

    // a foreign key, a unique key, a primary key and a trigger cannot be caused by one message's value: they stop the work (F1)
    const fkFail = catchError(() => db.prepare("INSERT INTO items (parent_id, code, n) VALUES (?, 'd', 1)").run(999));
    assert.equal(isRowFault(fkFail), false);
    assert.match(describeRowFault(fkFail), /FOREIGN KEY constraint failed/);

    const uniqueFail = catchError(() => db.prepare("INSERT INTO items (parent_id, code, n) VALUES (1, 'a', 2)").run());
    assert.equal(isRowFault(uniqueFail), false);
    assert.match(describeRowFault(uniqueFail), /UNIQUE constraint failed/);

    const pkFail = catchError(() => db.prepare("INSERT INTO items (id, parent_id, code, n) VALUES (1, 1, 'pk', 1)").run());
    assert.equal(isRowFault(pkFail), false);

    db.exec("CREATE TRIGGER refuse_t BEFORE INSERT ON items WHEN NEW.code = 'trig' BEGIN SELECT RAISE(ABORT, 'refused by trigger'); END;");
    const triggerFail = catchError(() => db.prepare("INSERT INTO items (parent_id, code, n) VALUES (1, 'trig', 1)").run());
    assert.equal(isRowFault(triggerFail), false);

    const bindBool = catchError(() => db.prepare("INSERT INTO items (parent_id, code, n) VALUES (1, 'e', ?)").run(true as unknown as number));
    assert.equal(isRowFault(bindBool), true);
    assert.equal(describeRowFault(bindBool), "ERR_INVALID_ARG_TYPE");

    const bindHugeBigInt = catchError(() => db.prepare("INSERT INTO items (parent_id, code, n) VALUES (1, 'f', ?)").run((1n << 65n) as unknown as number));
    assert.equal(isRowFault(bindHugeBigInt), true);
    assert.equal(describeRowFault(bindHugeBigInt), "ERR_INVALID_ARG_VALUE");

    const readOutOfRange = catchError(() => {
      db.prepare("INSERT INTO items (parent_id, code, n) VALUES (1, 'big', ?)").run(9007199254740993n as unknown as number);
      db.prepare("SELECT n FROM items WHERE code = 'big'").all();
    });
    assert.equal(isRowFault(readOutOfRange), true);
    assert.equal(describeRowFault(readOutOfRange), "ERR_OUT_OF_RANGE", "never leaks the value from err.message");
    db.close();
  });

  test("never classifies DB-level, syntax, or generic errors as row faults", () => {
    const db = new DatabaseSync(":memory:");
    const syntaxErr = catchError(() => db.prepare("INSERT INTO missing_table VALUES (1)").run());
    assert.equal(isRowFault(syntaxErr), false);
    db.close();

    for (const [label, err] of [
      ["SQLITE_BUSY", Object.assign(new Error("database is locked"), { errcode: 5 })],
      ["SQLITE_BUSY_SNAPSHOT", Object.assign(new Error("busy"), { errcode: 517 })],
      ["SQLITE_LOCKED", Object.assign(new Error("locked"), { errcode: 6 })],
      ["SQLITE_READONLY", Object.assign(new Error("readonly"), { errcode: 8 })],
      ["SQLITE_IOERR", Object.assign(new Error("disk I/O error"), { errcode: 10 })],
      ["SQLITE_CORRUPT", Object.assign(new Error("malformed"), { errcode: 11 })],
      ["SQLITE_FULL", Object.assign(new Error("database or disk is full"), { errcode: 13 })],
      ["plain Error", new Error("boom")],
      ["TypeError without code", new TypeError("oops")],
      ["null", null],
      ["primitive", "constraint"],
    ] as const) {
      assert.equal(isRowFault(err), false, label);
    }
    assert.equal(describeRowFault({}), "lỗi dữ liệu");
  });
});
