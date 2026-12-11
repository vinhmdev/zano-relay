import fs from "node:fs";
import type { Command } from "commander";
import { PrivateFileAdapter } from "../../../../core/filesystem/private_file_adapter.ts";
import { CliContextAdapter, type CliDeps } from "../../../../shared/cli/cli_context_adapter.ts";
import type { ResolvedConfig } from "../../../../shared/config/app_config.ts";
import type { Paths } from "../../../../shared/config/data_path_config.ts";
import { SaveAccountUseCase } from "../../account/index.ts";
import type { SessionCheck } from "../models/session_check_model.ts";
import { CheckSessionUseCase } from "../usecases/check_session_usecase.ts";
import { LoginLockUseCase } from "../usecases/login_lock_usecase.ts";
import { LogoutUseCase } from "../usecases/logout_usecase.ts";
import type { DaemonStopResult } from "../models/daemon_stop_result_model.ts";
import { PersistSessionUseCase } from "../usecases/persist_session_usecase.ts";

export interface SessionHandlerDeps {
  /**
   * Whether Zalo accepts the saved session, from the same evidence status shows (the last login's verdict, the open
   * incident, the daemon.log fallback); composed in bootstrap, where those features meet (QA F4 nit).
   */
  sessionCheck(paths: Paths, daemonLogFile: string): SessionCheck;
  /**
   * `logout`: stop and remove the instance's background listener (its launchd job, ADR-0008) before the session is
   * deleted; a job still running makes logout fail and keep the session. Composed in bootstrap, which owns the job.
   */
  stopDaemon(config: ResolvedConfig): Promise<DaemonStopResult>;
}

/** `login`: QR login and session file. `logout`: stop the background listener and delete the session. */
function register(program: Command, deps: CliDeps, gate: SessionHandlerDeps): void {
  program.command("login")
    .description("Đăng nhập bằng QR: in QR ra terminal, lưu PNG vào thư mục dữ liệu, lưu phiên (cookie, imei, userAgent) với quyền 0600")
    .option("--force", "đăng nhập lại kể cả khi đã có phiên")
    .option("--no-terminal-qr", "không in QR ra terminal, chỉ lưu file PNG")
    .action(async (opts: { force?: boolean; terminalQr: boolean }, cmd: Command) => {
      const { paths, log, config } = CliContextAdapter.resolveContext(cmd);
      // a session Zalo refused is no reason to ask for --force (QA F4); "refused" exactly when status says logged out,
      // even before a new-build daemon has written session-check.json (its log line is enough)
      if (!opts.force && fs.existsSync(paths.sessionFile) && gate.sessionCheck(paths, `${config.instance.logDir}/daemon.log`).state !== "refused") {
        deps.out(`Đã có phiên ở ${paths.sessionFile}. Dùng \`login --force\` để đăng nhập lại.`);
        return;
      }
      // one QR login at a time per instance, shared with the config UI (ADR-0007 §11)
      LoginLockUseCase.acquire(paths.dataDir);
      try {
        const client = await deps.loginQr(paths, log, opts.terminalQr);
        PersistSessionUseCase.execute(client, paths, log);
        CheckSessionUseCase.recordQrLogin(paths.dataDir);
        CliContextAdapter.withDatabase(paths, (db) => new SaveAccountUseCase(db).ensureAccount(client.ownId));
      } finally {
        LoginLockUseCase.release(paths.dataDir);
      }
      deps.out(`Đăng nhập thành công. Phiên lưu ở ${paths.sessionFile} (mode ${PrivateFileAdapter.fileMode(paths.sessionFile)}).`);
    });

  program.command("logout")
    .description("Đăng xuất Zalo trên máy này: dừng và gỡ tiến trình nghe tin nền, xoá phiên đã lưu (tin nhắn đã lưu vẫn giữ)")
    .action(async (_opts: unknown, cmd: Command) => {
      const { paths, config } = CliContextAdapter.resolveContext(cmd);
      // DaemonStillRunningError (job still loaded) reaches main: "Lỗi: …", exit 1, session kept
      const { hadSession, daemon } = await LogoutUseCase.execute(paths, () => gate.stopDaemon(config));
      deps.out([
        daemon?.message ?? "",
        hadSession ? `Đã đăng xuất: xoá phiên ${paths.sessionFile}. Tin nhắn đã lưu vẫn còn.` : `Không có phiên đã lưu ở ${paths.sessionFile}: không có gì để xoá.`,
      ].filter(Boolean).join("\n"));
    });
}

export const SessionHandler = { register } as const;
