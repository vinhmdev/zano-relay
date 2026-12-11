import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import type { SessionCredentials } from "../../../../../../src/shared/zalo/zalo_client_model.ts";
import { SessionFileRepository } from "../../../../../../src/domains/identity/session/adapters/session_file_repository.ts";
import { PersistSessionUseCase } from "../../../../../../src/domains/identity/session/usecases/persist_session_usecase.ts";
import { tempDir } from "../../../../../support/database_fixture.ts";
import { FakeZaloClient } from "../../../../../support/zalo_client_fake.ts";

/** A client that has fresh cookies (what zca-js gives after a login, a refresh or a sync). */
class RefreshedClient extends FakeZaloClient {
  override currentCredentials(): SessionCredentials {
    return { imei: "imei-fresh", userAgent: "UA", cookie: [] };
  }
}

const pathsIn = (dir: string) => ({ dataDir: dir, dbFile: path.join(dir, "zano-relay.db"), sessionFile: path.join(dir, "session.json"), qrFile: path.join(dir, "qr.png") });

test("a refresh (daemon, listen, sync) replaces an existing session.json with the latest cookies", (t) => {
  const { dir, cleanup } = tempDir();
  t.after(cleanup);
  const paths = pathsIn(dir);
  SessionFileRepository.saveSession(paths.sessionFile, { imei: "imei-old", userAgent: "UA", cookie: [] });
  PersistSessionUseCase.execute(new RefreshedClient(), paths, LoggerAdapter.silentLogger);
  assert.equal(SessionFileRepository.loadSession(paths.sessionFile)?.imei, "imei-fresh");
});

test("a refresh never brings back a session.json that was deleted meanwhile (logout, delete-data)", (t) => {
  const { dir, cleanup } = tempDir();
  t.after(cleanup);
  const paths = pathsIn(dir);
  PersistSessionUseCase.execute(new RefreshedClient(), paths, LoggerAdapter.silentLogger);
  assert.deepEqual(fs.readdirSync(dir), [], "nothing written");
});

test("a QR login (captured credentials) creates session.json when there is none", (t) => {
  const { dir, cleanup } = tempDir();
  t.after(cleanup);
  const paths = pathsIn(dir);
  PersistSessionUseCase.execute(new FakeZaloClient(), paths, LoggerAdapter.silentLogger, { imei: "imei-qr", userAgent: "UA", cookie: [], fake: true } as SessionCredentials);
  assert.equal(SessionFileRepository.loadSession(paths.sessionFile)?.imei, "imei-qr");
  fs.rmSync(paths.sessionFile);
  PersistSessionUseCase.execute(new RefreshedClient(), paths, LoggerAdapter.silentLogger, { imei: "imei-qr", userAgent: "UA", cookie: [] });
  assert.equal(SessionFileRepository.loadSession(paths.sessionFile)?.imei, "imei-fresh", "the latest cookies win");
});
