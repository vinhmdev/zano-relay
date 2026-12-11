import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { StaticFileAdapter } from "../../../../src/core/network/static_file_adapter.ts";
import { tempDir } from "../../../support/database_fixture.ts";

test("serves files inside the folder only: / is index.html, traversal, dot files, symlinks out and unknown types are refused", (t) => {
  const { dir, cleanup } = tempDir();
  t.after(cleanup);
  const root = path.join(dir, "ui");
  fs.mkdirSync(path.join(root, "assets"), { recursive: true });
  fs.writeFileSync(path.join(root, "index.html"), "<p>hi</p>");
  fs.writeFileSync(path.join(root, "assets", "app-1.js"), "x()");
  fs.writeFileSync(path.join(root, ".env"), "SECRET=1");
  fs.writeFileSync(path.join(dir, "outside.js"), "nope");
  fs.symlinkSync(path.join(dir, "outside.js"), path.join(root, "assets", "link.js"));
  fs.writeFileSync(path.join(root, "notes.md"), "md");

  const index = StaticFileAdapter.readStaticFile(root, "/");
  assert.equal(index?.contentType, "text/html; charset=utf-8");
  assert.equal(index?.body.toString(), "<p>hi</p>");
  assert.equal(StaticFileAdapter.readStaticFile(root, "/assets/app-1.js")?.contentType, "text/javascript; charset=utf-8");
  for (const p of ["/../outside.js", "/assets/%2e%2e/%2e%2e/outside.js", "/.env", "/assets/link.js", "/notes.md", "/assets", "/missing.js", "/%E0%A4%A"]) {
    assert.equal(StaticFileAdapter.readStaticFile(root, p), null, p);
  }
});
