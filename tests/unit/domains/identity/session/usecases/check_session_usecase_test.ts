import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CheckSessionUseCase } from "../../../../../../src/domains/identity/session/index.ts";
import { SessionFileRepository } from "../../../../../../src/domains/identity/session/adapters/session_file_repository.ts";
import { tempDir } from "../../../../../support/database_fixture.ts";

test("session state from the file alone: none, real, fake, broken", () => {
  const { dir, cleanup } = tempDir();
  try {
    const file = path.join(dir, "session.json");
    assert.equal(CheckSessionUseCase.execute(file), "no_session");
    SessionFileRepository.saveSession(file, { imei: "imei-1", userAgent: "Mozilla/5.0", cookie: [{ key: "k", value: "v" }] });
    assert.equal(CheckSessionUseCase.execute(file), "saved");
    SessionFileRepository.saveSession(file, { imei: "fake-imei", userAgent: "UA", cookie: [], fake: true });
    assert.equal(CheckSessionUseCase.execute(file), "fake");
    fs.writeFileSync(file, "{not json");
    assert.equal(CheckSessionUseCase.execute(file), "invalid");
  } finally {
    cleanup();
  }
});

test("does Zalo accept the saved session (QA F4): missing, unknown, refused, valid; a newer login ends a refusal", () => {
  const { dir, cleanup } = tempDir();
  try {
    const file = path.join(dir, "session.json");
    const check = (incident: { at: number; reason: string } | null = null, acceptedAt: number[] = []) =>
      CheckSessionUseCase.check(dir, file, { refusals: incident ? [incident] : [], acceptedAt });
    const verdict = (v: object) => fs.writeFileSync(path.join(dir, "session-check.json"), JSON.stringify(v));
    assert.equal(check().state, "missing", "no file");
    SessionFileRepository.saveSession(file, { imei: "i", userAgent: "UA", cookie: [] });
    const savedAt = SessionFileRepository.loadSession(file)?.savedAt ?? 0;
    assert.equal(check().state, "unknown", "saved, nobody logged in with it yet: not claimed as logged in");

    // the daemon's login was refused after the session was saved (exit 2)
    verdict({ verdict: "refused", at: savedAt + 10, reason: "login_failed" });
    assert.deepEqual(check(), { state: "refused", refusedAt: savedAt + 10, refusedReason: "login_failed", acceptedAt: null });
    // an open incident that says the same (an older daemon that writes no verdict, ADR-0004)
    fs.rmSync(path.join(dir, "session-check.json"));
    assert.equal(check({ at: savedAt + 20, reason: "kicked" }).state, "refused");
    assert.equal(check({ at: savedAt + 20, reason: "listener_kicked" }).state, "unknown", "a soft incident is no refusal");
    assert.equal(check({ at: savedAt - 1, reason: "login_failed" }).state, "unknown", "refused before this session was saved: a newer login replaced it");

    // accepted, then refused later: the newest wins both ways
    verdict({ verdict: "accepted", at: savedAt + 30, reason: null });
    assert.deepEqual(check(), { state: "valid", refusedAt: null, refusedReason: null, acceptedAt: savedAt + 30 });
    assert.equal(check({ at: savedAt + 40, reason: "login_failed" }).state, "refused");
    assert.equal(check({ at: savedAt + 25, reason: "login_failed" }).state, "valid");

    // the listener connected after a refusal: that clears it (a connect needs a valid session)
    assert.equal(check({ at: savedAt + 60, reason: "login_failed" }, [savedAt + 70]).state, "valid");
    assert.equal(check({ at: savedAt + 60, reason: "login_failed" }, [savedAt + 55]).state, "refused");

    CheckSessionUseCase.recordQrLogin(dir, savedAt + 50);
    assert.equal(check().state, "valid");
    fs.writeFileSync(path.join(dir, "session-check.json"), "{broken");
    assert.equal(check().state, "unknown", "an unreadable verdict is no verdict");
    SessionFileRepository.saveSession(file, { imei: "i", userAgent: "UA", cookie: [], fake: true });
    assert.equal(check().state, "missing", "a fake client's session is not a usable one");
  } finally {
    cleanup();
  }
});
