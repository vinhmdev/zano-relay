import type { Db } from "../../core/database/database_adapter.ts";
import type { Logger } from "../../core/logging/logger_adapter.ts";
import type { ResolvedConfig } from "../config/app_config.ts";
import type { ZaloClient } from "../zalo/zalo_client_model.ts";

/**
 * One instance as the config UI's routes see it (ADR-0007 §2): opened through the same resolver as the CLI, its own
 * database handle and at most one Zalo client, never shared with another instance.
 */
export interface UiInstanceContext {
  name: string;
  db: Db;
  config: ResolvedConfig;
  log: Logger;
  /** log in with the saved session once; a failed login is retried on the next call */
  zalo: () => Promise<ZaloClient>;
  /** forget the logged-in client (after a new QR login wrote a new session) */
  resetZalo: () => void;
  /** aborts when the UI process stops (Ctrl+C, SIGTERM): long work ends at its next step */
  signal: AbortSignal;
  /**
   * For work that uses the saved session (Đồng bộ ngay, a phone pull run by this page): aborts when the UI process
   * stops or when `endSession` is called, so that work ends at its next step instead of running on after Đăng xuất.
   */
  sessionSignal: () => AbortSignal;
  /** Đăng xuất: abort the work started on `sessionSignal` and forget the logged-in client */
  endSession: () => void;
  /** background work the process waits for (bounded) before it closes the database */
  track: (work: Promise<unknown>) => void;
  now: () => number;
}

/** A request after the UI's checks (Host, Origin, Sec-Fetch-Site, body size, JSON). */
export interface UiRequest {
  params: Record<string, string>;
  query: URLSearchParams;
  /** parsed JSON body; undefined when there was none */
  body: unknown;
}

export type UiResponse =
  | { status: number; json?: unknown }
  | { status: number; binary: { body: Buffer; contentType: string } };

/** One route of an instance, mounted under `/api/v1/instances/{instance}` (path like `/sync-runs/:run_id`). */
export interface UiRoute {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  handle(req: UiRequest, ctx: UiInstanceContext): Promise<UiResponse> | UiResponse;
}

/** Stable error codes of the API contract (contracts/config_ui_api.openapi.yaml, Error.code). */
export type UiErrorCode =
  | "forbidden_host" | "forbidden_origin" | "not_found" | "instance_unavailable" | "version_conflict"
  | "busy" | "refused" | "invalid_request" | "payload_too_large" | "unsupported_media_type" | "login_in_progress"
  | "session_valid_use_force" | "daemon_not_installed" | "daemon_unknown" | "session_refused" | "file_changed" | "unparseable_file" | "managed_elsewhere"
  | "entry_conflict" | "path_outside_home" | "plan_expired" | "url_not_allowed" | "draft_stale" | "upgrade_needed";
