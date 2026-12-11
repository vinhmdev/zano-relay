import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import type { Paths } from "../../../../shared/config/data_path_config.ts";
import type { SessionCredentials, ZaloClient } from "../../../../shared/zalo/zalo_client_model.ts";
import { SessionFileRepository } from "../adapters/session_file_repository.ts";

/**
 * Save the session with the latest cookies (the server may have refreshed them).
 * - After a QR login, `captured` is what Zalo sent during the login: it is saved when the client has no cookies of its
 *   own (a fake client), and only a QR login may create session.json; it does so only here, once the login succeeded,
 *   never midway (owner decision 2026-12-11).
 * - Without `captured` (the daemon's refresh, `listen`, `sync`, the CLI login's re-save) it only replaces a session.json
 *   that is still there: one deleted meanwhile by logout or delete-data is never brought back (review of 6a137d1).
 */
function execute(client: ZaloClient, paths: Paths, log: Logger, captured: SessionCredentials | null = null): void {
  if (captured === null && !SessionFileRepository.hasSessionFile(paths.sessionFile)) {
    log.debug("Không lưu cookie mới: file phiên đã bị xoá (đăng xuất hoặc delete-data)");
    return;
  }
  const creds = client.currentCredentials() ?? captured;
  if (creds) {
    SessionFileRepository.saveSession(paths.sessionFile, creds, client.ownId);
    log.debug("Đã lưu lại cookie mới nhất vào file phiên");
  }
}

export const PersistSessionUseCase = { execute } as const;
