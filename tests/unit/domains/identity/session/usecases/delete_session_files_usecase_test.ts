import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DeleteSessionFilesUseCase } from "../../../../../../src/domains/identity/session/usecases/delete_session_files_usecase.ts";
import { tempDir } from "../../../../../support/database_fixture.ts";

test("lists and deletes only the session's files: session.json, session-check.json, qr.png, old session-backup-*.json", (t) => {
  const { dir, cleanup } = tempDir();
  t.after(cleanup);
  const paths = { dataDir: dir, sessionFile: path.join(dir, "session.json"), qrFile: path.join(dir, "qr.png") };
  assert.deepEqual(DeleteSessionFilesUseCase.list(paths), [], "nothing there");
  const mine = ["session.json", "session-check.json", "qr.png", "session-backup-20261210T101500123Z.json"];
  const others = ["zano-relay.db", "instance.json", "session-backup-notes.json", "login.lock"];
  for (const n of [...mine, ...others]) fs.writeFileSync(path.join(dir, n), "x");
  assert.deepEqual(DeleteSessionFilesUseCase.list(paths), mine.map((n) => path.join(dir, n)));
  assert.deepEqual(DeleteSessionFilesUseCase.execute(paths), mine.map((n) => path.join(dir, n)));
  assert.deepEqual(fs.readdirSync(dir).sort(), [...others].sort());
});
