import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PrivateFileAdapter } from "../../../../src/core/filesystem/private_file_adapter.ts";
import { tempDir } from "../../../support/database_fixture.ts";

const { createPrivateFileExclusive, fileMode, writePrivateFile } = PrivateFileAdapter;

test("exclusive create: the first writer wins with a complete 0600 file; a second never overwrites it; no temp files left", () => {
  const { dir, cleanup } = tempDir();
  try {
    const file = path.join(dir, "instance.json");
    assert.equal(createPrivateFileExclusive(file, "first\n"), true);
    assert.equal(createPrivateFileExclusive(file, "second\n"), false);
    assert.equal(fs.readFileSync(file, "utf8"), "first\n");
    assert.equal(fileMode(file), "0600");
    assert.deepEqual(fs.readdirSync(dir), ["instance.json"]);
  } finally {
    cleanup();
  }
});

test("exclusive create: other errors (missing parent dir) are thrown, not reported as 'exists'", () => {
  const { dir, cleanup } = tempDir();
  try {
    assert.throws(() => createPrivateFileExclusive(path.join(dir, "nope", "f"), "x"), /ENOENT/);
  } finally {
    cleanup();
  }
});

test("atomic write: a failed rename removes the temp file and leaves the target as it was", () => {
  const { dir, cleanup } = tempDir();
  try {
    const file = path.join(dir, "session.json");
    writePrivateFile(file, "old\n");
    assert.equal(fileMode(file), "0600");
    writePrivateFile(file, "new\n");
    assert.equal(fs.readFileSync(file, "utf8"), "new\n");
    assert.deepEqual(fs.readdirSync(dir), ["session.json"], "no temp file after a write");
    // a non-empty directory as the target: the temp file is written, the rename fails
    const blocked = path.join(dir, "blocked");
    fs.mkdirSync(blocked);
    fs.writeFileSync(path.join(blocked, "keep"), "x");
    assert.throws(() => writePrivateFile(blocked, "new\n"));
    assert.deepEqual(fs.readdirSync(dir).sort(), ["blocked", "session.json"], "temp file removed on failure");
  } finally {
    cleanup();
  }
});
