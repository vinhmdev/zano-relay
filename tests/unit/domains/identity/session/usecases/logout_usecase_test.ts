import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { LoginLockAdapter } from "../../../../../../src/domains/identity/session/adapters/login_lock_adapter.ts";
import { SessionFileRepository } from "../../../../../../src/domains/identity/session/adapters/session_file_repository.ts";
import { DaemonStillRunningError } from "../../../../../../src/domains/identity/session/models/daemon_stop_result_model.ts";
import { LoginInProgressError } from "../../../../../../src/domains/identity/session/models/qr_login_state_model.ts";
import { LogoutUseCase } from "../../../../../../src/domains/identity/session/usecases/logout_usecase.ts";
import { tempDir } from "../../../../../support/database_fixture.ts";

test("logout stops the daemon first, then deletes session.json without keeping a copy; the lock is released", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const sessionFile = path.join(dir, "session.json");
    SessionFileRepository.saveSession(sessionFile, { imei: "i", userAgent: "UA", cookie: [] });
    const order: string[] = [];
    const r = await LogoutUseCase.execute({ dataDir: dir, sessionFile }, async () => {
      order.push(fs.existsSync(sessionFile) ? "stop with session still there" : "stop after delete");
      return { isRemoved: true, isStillRunning: false, isStopRequested: true, message: "Đã dừng." };
    });
    assert.deepEqual(order, ["stop with session still there"]);
    assert.equal(r.hadSession, true);
    assert.equal(r.daemon?.isRemoved, true);
    assert.deepEqual(fs.readdirSync(dir), [], "no session, no backup, no lock left");
    assert.equal((await LogoutUseCase.execute({ dataDir: dir, sessionFile }, async () => null)).hadSession, false);
  } finally {
    cleanup();
  }
});

test("logout is refused while a QR login holds the instance's lock, and then touches nothing", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const sessionFile = path.join(dir, "session.json");
    SessionFileRepository.saveSession(sessionFile, { imei: "i", userAgent: "UA", cookie: [] });
    // another live process (this test's parent) holds the lock, as a CLI login would
    assert.equal(LoginLockAdapter.acquire(dir, process.ppid), null);
    let stopped = false;
    await assert.rejects(() => LogoutUseCase.execute({ dataDir: dir, sessionFile }, async () => { stopped = true; return null; }), LoginInProgressError);
    assert.equal(stopped, false);
    assert.ok(fs.existsSync(sessionFile));
    LoginLockAdapter.release(dir);
  } finally {
    cleanup();
  }
});

test("a daemon still running after the stop keeps session.json: DaemonStillRunningError, and the lock is released (review finding 1)", async () => {
  const { dir, cleanup } = tempDir();
  try {
    const sessionFile = path.join(dir, "session.json");
    SessionFileRepository.saveSession(sessionFile, { imei: "i", userAgent: "UA", cookie: [] });
    await assert.rejects(
      () => LogoutUseCase.execute({ dataDir: dir, sessionFile }, async () => ({ isRemoved: false, isStillRunning: true, isStopRequested: false, message: "Tiến trình nghe tin nền vẫn chạy." })),
      (err: unknown) => err instanceof DaemonStillRunningError && /vẫn chạy/.test(err.message) && /phiên đã lưu vẫn giữ nguyên\.$/.test(err.message),
    );
    assert.ok(fs.existsSync(sessionFile), "the session stays");
    assert.ok(!fs.existsSync(LoginLockAdapter.lockFile(dir)), "lock released");
  } finally {
    cleanup();
  }
});
