import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { SessionFileRepository } from "../../../../../../src/domains/identity/session/adapters/session_file_repository.ts";
import { LoginUnavailableError, SessionExpiredError } from "../../../../../../src/domains/identity/session/models/session_file_model.ts";
import { CheckSessionUseCase } from "../../../../../../src/domains/identity/session/usecases/check_session_usecase.ts";
import { ConnectSessionUseCase, type SessionLogin } from "../../../../../../src/domains/identity/session/usecases/connect_session_usecase.ts";
import { DataPathConfig } from "../../../../../../src/shared/config/data_path_config.ts";
import { tempDir } from "../../../../../support/database_fixture.ts";
import { FakeZaloClient } from "../../../../../support/zalo_client_fake.ts";

function withSession(fn: (paths: ReturnType<typeof DataPathConfig.pathsFor>) => Promise<void>): Promise<void> {
  const tmp = tempDir();
  const paths = DataPathConfig.pathsFor(tmp.dir);
  // a real-looking (not fake-client) session, so the login seam is reached
  SessionFileRepository.saveSession(paths.sessionFile, { imei: "imei-1", userAgent: "Mozilla/5.0", cookie: [] });
  return fn(paths).finally(() => tmp.cleanup());
}

const failing = (err: Error, status: number | null = null): SessionLogin => (_s, _log, onHttpStatus) => {
  if (status !== null) onHttpStatus(status);
  return Promise.reject(err);
};

test("login with Zalo unreachable is a LoginUnavailableError (exit 1, launchd retries), not a session loss (review 4)", async () => {
  await withSession(async (paths) => {
    const offline = new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND wpa.chat.zalo.me"), { code: "ENOTFOUND" }) });
    await assert.rejects(ConnectSessionUseCase.execute(paths, LoggerAdapter.silentLogger, failing(offline)),
      (err: Error) => err instanceof LoginUnavailableError && !(err instanceof SessionExpiredError) && /mạng chưa sẵn sàng/.test(err.message));
    await assert.rejects(ConnectSessionUseCase.execute(paths, LoggerAdapter.silentLogger, failing(new Error("Failed to fetch login info: Service Unavailable"), 503)),
      (err: Error) => err instanceof LoginUnavailableError && /HTTP 503/.test(err.message));
  });
});

test("Zalo rejecting the saved session stays a SessionExpiredError (login_failed); no session file is no_session", async () => {
  await withSession(async (paths) => {
    const rejected = Object.assign(new Error("Đăng nhập thất bại"), { name: "ZcaApiError" });
    await assert.rejects(ConnectSessionUseCase.execute(paths, LoggerAdapter.silentLogger, failing(rejected, 200)),
      (err: Error) => err instanceof SessionExpiredError && err.reason === "login_failed"
        // the page first, the npx form, never a bare `zano-relay <cmd>` (not on PATH for npx users)
        && /trang cấu hình.*npx github:vinhmdev\/zano-relay web.*npx github:vinhmdev\/zano-relay login --force/.test(err.message)
        && !/(^|[^/])zano-relay login/.test(err.message));
  });
  const empty = tempDir();
  try {
    await assert.rejects(ConnectSessionUseCase.execute(DataPathConfig.pathsFor(empty.dir), LoggerAdapter.silentLogger, failing(new Error("never called"))),
      (err: Error) => err instanceof SessionExpiredError && err.reason === "no_session"
        && /Mở trang cấu hình để đăng nhập: npx github:vinhmdev\/zano-relay web/.test(err.message) && !/(^|[^/])zano-relay login/.test(err.message));
  } finally {
    empty.cleanup();
  }
});

test("Zalo's answer is recorded for status (QA F4): refused when it refuses the session, accepted after a login, nothing when unreachable", async () => {
  await withSession(async (paths) => {
    const check = () => CheckSessionUseCase.check(paths.dataDir, paths.sessionFile);
    assert.equal(check().state, "unknown", "saved, never tried");
    const offline = new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND wpa.chat.zalo.me"), { code: "ENOTFOUND" }) });
    await assert.rejects(ConnectSessionUseCase.execute(paths, LoggerAdapter.silentLogger, failing(offline)), LoginUnavailableError);
    assert.equal(check().state, "unknown", "unreachable says nothing about the session");

    const rejected = Object.assign(new Error("Đăng nhập thất bại"), { name: "ZcaApiError" });
    const at = Date.now() + 1_000;
    await assert.rejects(ConnectSessionUseCase.execute(paths, LoggerAdapter.silentLogger, failing(rejected, 200), () => at), SessionExpiredError);
    assert.deepEqual(check(), { state: "refused", refusedAt: at, refusedReason: "login_failed", acceptedAt: null });
    assert.equal(fs.statSync(path.join(paths.dataDir, "session-check.json")).mode & 0o777, 0o600);

    await ConnectSessionUseCase.execute(paths, LoggerAdapter.silentLogger, () => Promise.resolve(new FakeZaloClient()), () => at + 5);
    assert.deepEqual(check(), { state: "valid", refusedAt: null, refusedReason: null, acceptedAt: at + 5 });
  });
});
