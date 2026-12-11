import type { Db } from "../../../../core/database/database_adapter.ts";
import { PrivateFileAdapter } from "../../../../core/filesystem/private_file_adapter.ts";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import { SecretRedactionService } from "../../../../core/logging/secret_redaction_service.ts";
import type { Paths } from "../../../../shared/config/data_path_config.ts";
import type { SessionCredentials, ZaloClient } from "../../../../shared/zalo/zalo_client_model.ts";
import { SaveAccountUseCase } from "../../account/index.ts";
import { LoginLockAdapter } from "../adapters/login_lock_adapter.ts";
import type { QrLoginHooks } from "../adapters/zca_client_adapter.ts";
import { LoginInProgressError, SessionStillValidError, type QrLoginState } from "../models/qr_login_state_model.ts";
import type { SessionCheck } from "../models/session_check_model.ts";
import { CheckSessionUseCase } from "./check_session_usecase.ts";
import { PersistSessionUseCase } from "./persist_session_usecase.ts";

/** Runs one QR login (zca-js `loginQR` in production, a fake in tests). */
export type QrLoginDriver = (hooks: QrLoginHooks, log: Logger) => Promise<ZaloClient>;

const zcaDriver: QrLoginDriver = async (hooks, log) => {
  // loaded lazily so the UI process never loads zca-js until a login starts
  const { ZcaClientAdapter } = await import("../adapters/zca_client_adapter.ts");
  return ZcaClientAdapter.loginWithQr(hooks, log);
};

/** New QR codes made after the first one expires before the login gives up (about 100 s each: ~6–7 minutes). */
const MAX_QR_RENEWALS = 3;

const IDLE: QrLoginState = { status: "idle", qrRenewedAt: null, scannedBy: null, reason: null, ownId: null };

export interface RunQrLoginDeps {
  /** aborts the login (the UI process is stopping) */
  signal: AbortSignal;
  driver?: QrLoginDriver;
  now?: () => number;
  /** called once the new session is saved and the account recorded */
  onSucceeded?: (client: ZaloClient) => void;
  /**
   * Whether Zalo accepts the saved session, from the same evidence status shows (incident, daemon.log fallback;
   * composed in bootstrap, QA F4 nit). Default: session-check.json only.
   */
  sessionCheck?: () => SessionCheck;
}

/**
 * A QR login of one instance started from the config UI (ADR-0007 §11). It saves the session exactly like the CLI
 * `login`: the credentials Zalo sends midway stay in memory, and session.json is replaced (0600, atomic) only once the
 * login succeeded, so a login that fails midway leaves the saved session as it was; no copy of the old session is kept
 * (owner decision 2026-12-11). Then the account is recorded; the QR PNG also goes to qr.png (0600). One at a time per instance:
 * `login.lock` in the data dir, shared with the CLI. Like the CLI it never touches the listener lease: a QR login is
 * plain HTTP, so a running daemon keeps its listener and its old session until it is restarted.
 */
export class RunQrLoginUseCase {
  private readonly paths: Paths;
  private readonly db: Db;
  private readonly log: Logger;
  private readonly deps: RunQrLoginDeps;
  private readonly now: () => number;
  private state: QrLoginState = { ...IDLE };
  private png: Buffer | null = null;
  private running: Promise<void> | null = null;
  /** when the last login here succeeded (null otherwise) */
  private succeededAt: number | null = null;

  constructor(paths: Paths, db: Db, log: Logger, deps: RunQrLoginDeps) {
    this.paths = paths;
    this.db = db;
    this.log = log;
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /**
   * Where the login stands. The session check wins over a past result: once Zalo refuses the session after a login
   * here succeeded, that "succeeded" is over and the login is idle again, so the page offers a new login instead of a
   * daemon restart on a refused session (QA f61147f finding 1).
   */
  current(): QrLoginState {
    if (this.state.status === "succeeded" && this.succeededAt !== null) {
      const check = this.check();
      if (check.state === "refused" && (check.refusedAt ?? Infinity) >= this.succeededAt) {
        this.state = { ...IDLE };
        this.succeededAt = null;
      }
    }
    return { ...this.state };
  }

  /** Whether Zalo accepts the saved session: the caller's composed check, else session-check.json only. */
  private check(): SessionCheck {
    return this.deps.sessionCheck?.() ?? CheckSessionUseCase.check(this.paths.dataDir, this.paths.sessionFile);
  }

  /** The QR to scan, only while the login waits for a scan. */
  qrPng(): Buffer | null {
    return this.state.status === "waiting_scan" ? this.png : null;
  }

  /** The login running in the background, if any (the UI waits for it on shutdown). */
  pending(): Promise<void> | null {
    return this.running;
  }

  /**
   * Start a login. Refused while one runs (here or in another process: LoginInProgressError) and, without `force`,
   * while a real session is saved (SessionStillValidError). Returns at once; poll current().
   */
  start(force: boolean): QrLoginState {
    if (this.running) throw new LoginInProgressError("Đang có một lần đăng nhập QR cho instance này; quét mã đang hiện hoặc chờ nó hết hạn.");
    // a session Zalo refused needs no force: logging in again is the fix (QA F4)
    if (!force && CheckSessionUseCase.execute(this.paths.sessionFile) === "saved" && this.check().state !== "refused") {
      throw new SessionStillValidError("Instance này đã có phiên đăng nhập. Đăng nhập lại (force) sẽ thay phiên đó khi đăng nhập xong; phiên cũ không được giữ lại.");
    }
    const holder = LoginLockAdapter.acquire(this.paths.dataDir);
    if (holder !== null) throw new LoginInProgressError(`Đang có một lần đăng nhập QR khác cho instance này (pid ${holder}: một trang cấu hình khác đang chạy, hoặc lệnh login, logout hay delete-data trong terminal); chờ nó xong rồi thử lại.`);
    this.state = { ...IDLE, status: "waiting_scan" };
    this.succeededAt = null;
    this.png = null;
    this.running = this.run().finally(() => {
      LoginLockAdapter.release(this.paths.dataDir);
      this.running = null;
      this.png = null;
    });
    return this.current();
  }

  private async run(): Promise<void> {
    let renewals = 0;
    let declined = false;
    let captured: SessionCredentials | null = null;
    const hooks: QrLoginHooks = {
      signal: this.deps.signal,
      onQr: (png) => {
        this.png = png;
        PrivateFileAdapter.writePrivateFile(this.paths.qrFile, png);
        this.state = { ...this.state, status: "waiting_scan", qrRenewedAt: this.now(), scannedBy: null };
      },
      onScanned: (name) => {
        this.state = { ...this.state, status: "scanned", scannedBy: name };
      },
      onExpired: () => {
        if (renewals >= MAX_QR_RENEWALS) return false;
        renewals++;
        return true;
      },
      onDeclined: () => {
        declined = true;
      },
      onCredentials: (creds) => {
        captured = creds;
      },
    };
    try {
      const client = await (this.deps.driver ?? zcaDriver)(hooks, this.log);
      PersistSessionUseCase.execute(client, this.paths, this.log, captured);
      CheckSessionUseCase.recordQrLogin(this.paths.dataDir, this.now());
      new SaveAccountUseCase(this.db, this.now).ensureAccount(client.ownId);
      this.state = { ...this.state, status: "succeeded", ownId: client.ownId, reason: null };
      this.succeededAt = this.now();
      this.log.info(`Đăng nhập QR thành công (tài khoản ${client.ownId}); phiên lưu ở ${this.paths.sessionFile}.`);
      this.deps.onSucceeded?.(client);
    } catch (err) {
      const why = SecretRedactionService.redactText((err as Error).message);
      if (this.deps.signal.aborted) this.state = { ...this.state, status: "failed", reason: "Đã dừng (giao diện cấu hình tắt)." };
      else if (declined) this.state = { ...this.state, status: "failed", reason: "Đăng nhập bị từ chối trên điện thoại." };
      else if (renewals >= MAX_QR_RENEWALS && this.state.status === "waiting_scan") {
        this.state = { ...this.state, status: "expired", reason: "Mã QR hết hạn nhiều lần mà chưa được quét; bấm tạo mã mới." };
      } else this.state = { ...this.state, status: "failed", reason: why };
      this.log.warn(`Đăng nhập QR không xong: ${this.state.reason ?? why}`);
    }
  }
}
