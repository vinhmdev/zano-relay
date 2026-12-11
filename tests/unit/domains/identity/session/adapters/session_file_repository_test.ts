import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { SessionFileRepository } from "../../../../../../src/domains/identity/session/adapters/session_file_repository.ts";
import { tempDir } from "../../../../../support/database_fixture.ts";

test("saveSession replaces session.json in place (0600) and keeps no copy of the old session", (t) => {
  const { dir, cleanup } = tempDir();
  t.after(cleanup);
  const file = path.join(dir, "session.json");
  SessionFileRepository.saveSession(file, { imei: "imei-old", userAgent: "UA", cookie: [] });
  SessionFileRepository.saveSession(file, { imei: "imei-new", userAgent: "UA", cookie: [] }, "42");
  assert.deepEqual(fs.readdirSync(dir), ["session.json"], "no backup, no temp file");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(SessionFileRepository.loadSession(file)?.imei, "imei-new");
  assert.equal(SessionFileRepository.loadSession(file)?.ownId, "42");
});

test("saveSession that cannot replace the file leaves the old target and no temp file behind", (t) => {
  const { dir, cleanup } = tempDir();
  t.after(cleanup);
  // a directory where session.json should be: the temp file is written, the rename fails
  const file = path.join(dir, "session.json");
  fs.mkdirSync(file);
  fs.writeFileSync(path.join(file, "keep"), "x");
  assert.throws(() => SessionFileRepository.saveSession(file, { imei: "imei-new", userAgent: "UA", cookie: [] }));
  assert.deepEqual(fs.readdirSync(dir), ["session.json"], "temp file removed");
  assert.deepEqual(fs.readdirSync(file), ["keep"]);
});
