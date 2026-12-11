import type { Paths } from "../../../../shared/config/data_path_config.ts";
import { SessionFileRepository } from "../adapters/session_file_repository.ts";

type SessionPaths = Pick<Paths, "dataDir" | "sessionFile" | "qrFile">;

/** What delete-data would remove of the session: session.json, session-check.json, qr.png, old session-backup-*.json. */
function list(paths: SessionPaths): string[] {
  return SessionFileRepository.sessionFilesIn(paths);
}

/**
 * Delete the session's files for good (delete-data; the caller holds the login lock and has checked that no listener
 * uses the session). Returns what was deleted. No copy is kept.
 */
function execute(paths: SessionPaths): string[] {
  const files = list(paths);
  SessionFileRepository.removeFiles(files);
  return files;
}

export const DeleteSessionFilesUseCase = { list, execute } as const;
