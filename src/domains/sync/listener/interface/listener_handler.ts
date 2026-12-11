import type { Command } from "commander";
import { CliContextAdapter, type CliDeps } from "../../../../shared/cli/cli_context_adapter.ts";
import { PersistSessionUseCase, SessionExpiredError } from "../../../identity/session/index.ts";
import { ListenerBlockedError, type ListenerCompanionFactory } from "../models/listener_summary_model.ts";
import { CheckListenerFreeUseCase } from "../usecases/check_listener_free_usecase.ts";
import { RunListenerUseCase } from "../usecases/run_listener_usecase.ts";

/**
 * `listen` / `daemon` exit code when another live process (`listen`, `daemon`, `sync --phone-sync`)
 * holds the account's web listener. Checked before login, so a supervisor that restarts on it
 * only re-reads SQLite (ThrottleInterval-paced), never logs in again. The launchd daemon waits
 * instead of exiting (`daemon --launchd`, ADR-0003).
 */
export const EXIT_LISTEN_BLOCKED = 4;

/**
 * `listen`: realtime capture until Ctrl+C / SIGTERM. `companion` is what bootstrap runs beside the
 * listener (the webhook, ADR-0004); this feature never imports it.
 */
function register(program: Command, deps: CliDeps, companion?: ListenerCompanionFactory): void {
  program.command("listen")
    .description("Chạy liên tục: lưu tin nhắn, cảm xúc, thu hồi, sự kiện nhóm/bạn bè và tệp đính kèm theo thời gian thực. Dừng an toàn bằng Ctrl+C / SIGTERM")
    .option("--catch-up", "khi (re)connect, xin server các tin mới hơn tin cuối đã lưu (requestOldMessages)")
    .option("--max-reconnects <n>", "số lần tự kết nối lại sau khi zca-js bỏ cuộc", CliContextAdapter.intArg("max-reconnects"), 20)
    .action(async (opts: { catchUp?: boolean; maxReconnects: number }, cmd: Command) => {
      const { paths, log, config } = CliContextAdapter.resolveContext(cmd);
      let uninstall = () => {};
      const code = await CliContextAdapter.withDatabaseAsync(paths, async (db) => {
        // QA D2: a live lease elsewhere → exit 4 before any Zalo login
        const busy = CheckListenerFreeUseCase.execute(db);
        if (busy) {
          log.error(busy);
          return EXIT_LISTEN_BLOCKED;
        }
        // `listen` owns the listener like the daemon, so it also runs the companion (the webhook, ADR-0004)
        const side = companion?.(db, config, log) ?? null;
        // Ctrl+C / SIGTERM also ends a wait for a session_lost notification to go out
        const hold = new AbortController();
        let client;
        try {
          client = await deps.connect(paths, log);
        } catch (err) {
          if (side && err instanceof SessionExpiredError) {
            const off = deps.onSignal(() => hold.abort());
            try {
              await side.reportSessionLost(err.reason, { hold: hold.signal });
            } finally {
              off();
            }
          }
          throw err;
        }
        let lost = false;
        try {
          const listener = new RunListenerUseCase(db, client, log, {
            catchUp: !!opts.catchUp, maxReconnects: opts.maxReconnects, stableMs: config.listener.stableMs,
          }, side ? side.hooks : {});
          uninstall = deps.onSignal((sig) => {
            log.info(`Nhận ${sig}`);
            listener.stop("signal");
          });
          const done = listener.run();
          if (listener.ownsListener()) side?.start();
          const s = await done.catch((err: unknown) => {
            if (!(err instanceof ListenerBlockedError)) throw err;
            log.error(err.message);
            return null;
          });
          if (s === null) return EXIT_LISTEN_BLOCKED;
          lost = s.stopReason === "duplicate_connection";
          deps.out(`Listener dừng (${s.stopReason}). Tin mới ${s.ingest.messagesInserted}, cảm xúc ${s.ingest.reactions}, thu hồi ${s.ingest.undos}, sự kiện ${s.ingest.events}, lỗi xử lý ${s.handlerErrors}.`);
          PersistSessionUseCase.execute(client, paths, log);
          // 3000: another Zalo Web session took over on purpose → exit 0 so supervisors
          // (launchd SuccessfulExit=false, pm2 --stop-exit-codes 0) do not restart and kick it.
          // (3003 / listener_kicked never ends the run: the listener keeps retrying slowly.)
          // Giving up after repeated network failures → exit 3 so supervisors do restart.
          return s.stopReason === "gave_up" ? 3 : 0;
        } finally {
          uninstall();
          if (side) {
            const off = lost ? deps.onSignal(() => hold.abort()) : () => {};
            try {
              await side.stop(lost ? { hold: hold.signal } : {});
            } finally {
              off();
            }
          }
        }
      });
      deps.exit(code);
    });
}

export const ListenerHandler = { register } as const;
