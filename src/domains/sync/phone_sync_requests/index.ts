/**
 * sync/phone_sync_requests: the config UI's (and, while the daemon listens, CLI `sync --phone-sync`'s) requests to pull
 * history from the phone, run by the listener holder (the daemon) or, with no holder, by the UI itself (ADR-0007 §5,
 * ADR-0008). Owns table `phone_sync_requests`.
 */
export type { PhoneSyncOutcome } from "./models/phone_sync_request_model.ts";
export { ServePhoneSyncRequestsUseCase } from "./usecases/serve_phone_sync_requests_usecase.ts";
export { RunPhoneSyncByDaemonUseCase } from "./usecases/run_phone_sync_by_daemon_usecase.ts";
export { PhoneSyncRequestHttpHandler } from "./interface/phone_sync_request_http_handler.ts";

export const PHONE_SYNC_REQUESTS_OWNED_TABLES = ["phone_sync_requests"] as const;
