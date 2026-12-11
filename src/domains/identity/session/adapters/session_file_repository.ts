import fs from "node:fs";
import path from "node:path";
import { PrivateFileAdapter } from "../../../../core/filesystem/private_file_adapter.ts";
import type { Paths } from "../../../../shared/config/data_path_config.ts";
import type { SessionCredentials } from "../../../../shared/zalo/zalo_client_model.ts";
import { RELOGIN_ADVICE, SessionExpiredError, type SessionFile } from "../models/session_file_model.ts";
import { SessionCheckRepository } from "./session_check_repository.ts";

/**
 * Replace session.json atomically (temp file + rename in the same folder, PrivateFileAdapter.writePrivateFile): a
 * failed write leaves the old session as it was. No copy of the old session is ever kept (owner decision 2026-12-11).
 * `creds.fake` marks dummy credentials of a fake client; see isFakeSession.
 */
function saveSession(file: string, creds: SessionCredentials & { fake?: true }, ownId?: string): void {
  const data: SessionFile = { ...creds, savedAt: Date.now() };
  if (ownId) data.ownId = ownId;
  PrivateFileAdapter.writePrivateFile(file, JSON.stringify(data, null, 2));
}

/**
 * Read the saved session. Missing file → null. A file that is not JSON (truncated write,
 * manual edit) or lacks imei / userAgent / cookie → SessionExpiredError, so the CLI exits 2
 * like an expired session. The file content is never echoed (it holds cookies).
 */
function loadSession(file: string): SessionFile | null {
  if (!fs.existsSync(file)) return null;
  const invalid = (why: string, cause?: unknown) => new SessionExpiredError(
    `File phiên ${file} không hợp lệ (${why}). ${RELOGIN_ADVICE}`, cause === undefined ? undefined : { cause });
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw invalid("không phải JSON", err);
  }
  if (!parsed || typeof parsed !== "object") throw invalid("không phải object");
  const s = parsed as Partial<SessionFile>;
  if (typeof s.imei !== "string" || !s.imei || typeof s.userAgent !== "string" || !s.userAgent || !Array.isArray(s.cookie)) {
    throw invalid("thiếu imei, userAgent hoặc cookie");
  }
  return { ...s, savedAt: typeof s.savedAt === "number" ? s.savedAt : 0 } as SessionFile;
}

/**
 * A session written by a fake client: the `fake` marker, or (files written before the marker
 * existed) the dummy values the fake clients used. Never sent to Zalo.
 */
function isFakeSession(s: SessionFile): boolean {
  return s.fake === true || /^(fake-|dry-run)/.test(s.imei) || s.userAgent === "dry-run" || s.userAgent.includes("(fake)");
}

function sessionSummary(s: SessionFile): string {
  return `cookie: ${s.cookie.length} mục, imei: [REDACTED], lưu lúc ${new Date(s.savedAt).toISOString()}`;
}

/** Delete the saved session (logout, ADR-0008); true when there was one. No copy is kept. */
function removeSession(file: string): boolean {
  if (!fs.existsSync(file)) return false;
  fs.rmSync(file, { force: true });
  return true;
}

/** `session-backup-<UTC time>.json`: copies QR logins made before 2026-12-11. Never written now; delete-data removes them. */
const OLD_BACKUP_NAME = /^session-backup-\d{8}T\d{9}Z\.json$/;

/**
 * The session's files in the data dir that exist: session.json, session-check.json, qr.png and any old
 * session-backup-*.json. Not the database, the instance marker or anything else.
 */
function sessionFilesIn(paths: Pick<Paths, "dataDir" | "sessionFile" | "qrFile">): string[] {
  const names = fs.existsSync(paths.dataDir) ? fs.readdirSync(paths.dataDir) : [];
  const backups = names.filter((n) => OLD_BACKUP_NAME.test(n)).sort().map((n) => path.join(paths.dataDir, n));
  return [paths.sessionFile, path.join(paths.dataDir, SessionCheckRepository.FILE_NAME), paths.qrFile, ...backups]
    .filter((f) => fs.existsSync(f));
}

/** Whether session.json is there (whatever its content). */
function hasSessionFile(file: string): boolean {
  return fs.existsSync(file);
}

/** Delete the given files (no copy is kept); a file already gone is fine. */
function removeFiles(files: readonly string[]): void {
  for (const f of files) fs.rmSync(f, { force: true });
}

/** Reads and writes data/session.json (mode 0600). */
export const SessionFileRepository = {
  saveSession, loadSession, isFakeSession, sessionSummary, removeSession, sessionFilesIn, removeFiles, hasSessionFile,
} as const;
