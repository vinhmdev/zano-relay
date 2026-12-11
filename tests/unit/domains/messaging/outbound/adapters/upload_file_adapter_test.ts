import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { UploadFileAdapter } from "../../../../../../src/domains/messaging/outbound/adapters/upload_file_adapter.ts";
import { OutboundRefusedError } from "../../../../../../src/domains/messaging/outbound/models/send_attempt_model.ts";
import { tempDir } from "../../../../../support/database_fixture.ts";

test("reads only regular, non-empty files inside upload_dirs, after resolving symlinks and '..'", () => {
  const { dir, cleanup } = tempDir();
  try {
    const up = path.join(dir, "up");
    fs.mkdirSync(up);
    fs.writeFileSync(path.join(up, "a.txt"), "hello");
    fs.writeFileSync(path.join(up, "empty.txt"), "");
    fs.writeFileSync(path.join(dir, "secret.txt"), "nope");
    fs.symlinkSync(path.join(dir, "secret.txt"), path.join(up, "link.txt"));
    const ok = UploadFileAdapter.read(path.join(up, "a.txt"), [up], 100);
    assert.equal(ok.bytes.toString(), "hello");
    assert.equal(ok.real, fs.realpathSync(path.join(up, "a.txt")));
    const refused = (p: string, dirs: string[], max: number, why: RegExp) =>
      assert.throws(() => UploadFileAdapter.read(p, dirs, max), (e: unknown) => e instanceof OutboundRefusedError && why.test(e.message), p);
    refused(path.join(up, "a.txt"), [], 100, /upload_dirs/);
    refused(path.join(up, "link.txt"), [up], 100, /upload_dirs/);
    refused(path.join(up, "..", "secret.txt"), [up], 100, /upload_dirs/);
    refused(path.join(up, "missing.txt"), [up], 100, /không đọc được/);
    refused(path.join(up, "empty.txt"), [up], 100, /rỗng/);
    refused(path.join(up, "a.txt"), [up], 3, /giới hạn/);
    refused(up, [dir], 100, /tệp thường/);
  } finally {
    cleanup();
  }
});
