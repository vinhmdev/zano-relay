/**
 * Composition root of the CLI: builds the commander program from each feature's handler and
 * provides the real dependencies (zca-js login, stdout, signals, process exit).
 */
import fs from "node:fs";
import { Command } from "commander";
import { DatabaseAdapter, type Db } from "../core/database/database_adapter.ts";
import { MigrationAdapter } from "../core/database/migration_adapter.ts";
import { ReadOnlyDatabaseAdapter } from "../core/database/read_only_database_adapter.ts";
import { PrivateFileAdapter } from "../core/filesystem/private_file_adapter.ts";
import { LoggerAdapter, type Logger } from "../core/logging/logger_adapter.ts";
import { SecretRedactionService } from "../core/logging/secret_redaction_service.ts";
import { TimeService } from "../core/time/time_service.ts";
import { CliContextAdapter, type CliDeps } from "../shared/cli/cli_context_adapter.ts";
import { ConnectSessionUseCase, LoginUnavailableError, LoginWithQrUseCase, PersistSessionUseCase, SessionExpiredError, SessionHandler } from "../domains/identity/session/index.ts";
import { AgentAppHandler, AgentAppLocatorAdapter } from "../domains/integration/agent_apps/index.ts";
import { ExportHandler } from "../domains/messaging/export/index.ts";
import { MessageSearchHandler } from "../domains/messaging/messages/index.ts";
import { AllowlistHandler, ImportAllowlistUseCase, SendSettingsHandler } from "../domains/messaging/outbound/index.ts";
import { SendPolicyHandler } from "../domains/messaging/send_policies/index.ts";
import { DiscardBlockedDraftsUseCase } from "../domains/messaging/drafts/index.ts";
import { PingTargetHandler, RunWebhookUseCase, WebhookHandler } from "../domains/notification/webhook/index.ts";
import { StatsHandler } from "../domains/reporting/stats/index.ts";
import { AccountSyncHandler, type PhoneSyncByDaemon } from "../domains/sync/account_sync/index.ts";
import { RunPhoneSyncByDaemonUseCase } from "../domains/sync/phone_sync_requests/index.ts";
import { EXIT_LISTEN_BLOCKED, ListenerHandler, type ListenerCompanionFactory } from "../domains/sync/listener/index.ts";
import { AppConfig, ConfigError, type ResolvedConfig } from "../shared/config/app_config.ts";
import { DataPathConfig } from "../shared/config/data_path_config.ts";
import { DEFAULT_INSTANCE } from "../shared/config/instance_config.ts";
import { NPX_COMMAND, ProductNameConfig } from "../shared/config/product_name_config.ts";
import { DaemonLaunchdModule } from "./daemon_launchd_module.ts";
import { DaemonModule } from "./daemon_module.ts";
import { DeleteDataModule } from "./delete_data_module.ts";
import { InstanceModule } from "./instance_module.ts";
import { HttpConfigError, HttpPortInUseError, McpModule } from "./mcp_module.ts";
import { UiModule } from "./ui_module.ts";

const defaultDeps: CliDeps = {
  connect: ConnectSessionUseCase.execute,
  loginQr: LoginWithQrUseCase.execute,
  out: (t) => process.stdout.write(t.endsWith("\n") ? t : t + "\n"),
  onSignal: (handler) => {
    const h = (sig: NodeJS.Signals) => handler(sig);
    process.on("SIGINT", h);
    process.on("SIGTERM", h);
    return () => {
      process.off("SIGINT", h);
      process.off("SIGTERM", h);
    };
  },
  exit: (code) => {
    process.exitCode = code;
    process.stdout.write("", () => process.exit(code));
  },
};

/**
 * `daemon --launchd` stopped by SIGTERM/SIGINT (ADR-0008): not 0, so launchd's KeepAlive (SuccessfulExit false) starts
 * the background listener again after a kill. 143 = 128 + SIGTERM, the shell's code for it.
 */
const EXIT_STOPPED_BY_SIGNAL = 143;

/** db:migrate / db:status only call core/ (schema infrastructure, no feature owns them; see ADR-0001). */
function registerDatabaseCommands(program: Command, deps: CliDeps): void {
  program.command("db:migrate")
    .description("Áp dụng các migration còn thiếu (mọi lệnh khác cũng tự chạy bước này)")
    .action((_opts: unknown, cmd: Command) => {
      const { paths } = CliContextAdapter.resolveContext(cmd);
      const db = DatabaseAdapter.openDatabase(paths.dbFile);
      try {
        const applied = MigrationAdapter.migrate(db);
        deps.out(applied.length ? `Đã áp dụng: ${applied.join(", ")}` : "Schema đã ở phiên bản mới nhất.");
        deps.out(`DB: ${paths.dbFile} (mode ${PrivateFileAdapter.fileMode(paths.dbFile)})`);
      } finally {
        db.close();
      }
    });

  program.command("db:status")
    .description("Liệt kê migration đã/ chưa áp dụng")
    .action((_opts: unknown, cmd: Command) => {
      const { paths } = CliContextAdapter.resolveContext(cmd);
      const db = DatabaseAdapter.openDatabase(paths.dbFile);
      try {
        for (const m of MigrationAdapter.migrationStatus(db)) {
          deps.out(`${String(m.version).padStart(4, "0")}_${m.name}  ${m.applied ? `applied ${TimeService.iso(m.appliedAt)}` : "PENDING"}${m.checksumOk ? "" : "  CHECKSUM MISMATCH"}`);
        }
      } finally {
        db.close();
      }
    });
}

/**
 * `sync --phone-sync` while the daemon holds the listener (ADR-0008: the background listener is always on): queue it
 * for the daemon, as the config UI does (ADR-0007 §5), and wait; Ctrl+C stops the waiting, not the daemon's run.
 */
function phoneSyncByDaemon(deps: CliDeps): PhoneSyncByDaemon {
  return {
    isDaemonListening: (db) => new RunPhoneSyncByDaemonUseCase(db).isDaemonListening(),
    runByDaemon: async (db, sinceMs) => {
      deps.out("Tiến trình nghe tin nền đang giữ listener: nhờ nó đồng bộ từ điện thoại. Hãy bấm xác nhận trên điện thoại…");
      const stop = new AbortController();
      const off = deps.onSignal(() => stop.abort());
      try {
        const r = await new RunPhoneSyncByDaemonUseCase(db, deps.sleep ? { sleep: deps.sleep } : {}).execute(sinceMs, stop.signal);
        if (r.status === "done") {
          const count = (key: string): number => Number(r.result?.[key] ?? 0);
          // conversations Zalo gave no id are counted apart, as `sync --phone-sync` prints them here (QA df55bfe #6)
          const unresolved = count("phone_unresolved");
          return [`Đồng bộ từ điện thoại xong (tiến trình nền): hội thoại ${count("phone_conversations")}${unresolved ? ` (không xác định id: ${unresolved})` : ""}, `
            + `tin mới ${count("messages_new")}, tin cập nhật ${count("messages_updated")}.`];
        }
        if (r.status === "error" || r.status === "cancelled") return [`Đồng bộ từ điện thoại không xong: ${r.reason ?? r.status}.`];
        return [`Đã thôi chờ; tiến trình nền vẫn chạy yêu cầu #${r.id}. Xem kết quả trên trang cấu hình (${NPX_COMMAND} web).`];
      } finally {
        off();
      }
    },
  };
}

/** Wait for SIGINT/SIGTERM. */
const untilSignal = (deps: CliDeps): Promise<void> => new Promise((resolve) => {
  const uninstall = deps.onSignal(() => {
    uninstall();
    resolve();
  });
});

/**
 * The database for `mcp --read-only`: opened read-only, never migrated (a snapshot when this process cannot create the
 * side files, see ReadOnlyDatabaseAdapter). A missing database or one an older build left behind (pending migrations)
 * is a ConfigError (exit 78) that names the command to run, with --instance for a named instance.
 */
function openReadOnlyArchive(config: ResolvedConfig, log: Logger): ReadOnlyDatabaseAdapter {
  const { dbFile } = config.paths;
  const command = (sub: string): string => ProductNameConfig.cliCommand(sub, config.instance);
  if (!fs.existsSync(dbFile)) {
    throw new ConfigError(`Chưa có dữ liệu (${dbFile}): đăng nhập và đồng bộ trước trên trang cấu hình (${command("web")}), rồi chạy lại ${command("mcp --read-only")}.`);
  }
  const archive = ReadOnlyDatabaseAdapter.open(dbFile, (message) => log.warn(message));
  const pending = MigrationAdapter.pendingMigrations(archive.current());
  if (pending.length > 0) {
    archive.close();
    throw new ConfigError(`DB còn ${pending.length} migration chưa áp dụng (${pending.map((m) => m.name).join(", ")}); --read-only không migrate. `
      + `Chạy một lần \`${command("db:migrate")}\` (hoặc chạy daemon: \`${command("daemon")}\`), rồi chạy lại.`);
  }
  return archive;
}

/**
 * MCP server, daemon and config commands. They compose many features (every tool handler, the
 * listener, media download), so they live in bootstrap like the db commands (see ADR-0002).
 */
function registerServerCommands(program: Command, deps: CliDeps): void {
  program.command("mcp")
    .description("Chạy MCP server cho AI agent. Mặc định stdio (stdout chỉ chứa giao thức MCP, log ra stderr); không bao giờ mở listener")
    .option("--http", "phục vụ Streamable HTTP trên 127.0.0.1 (cần http.token) thay vì stdio")
    .option("--port <n>", "cổng HTTP (mặc định http.port trong config, 8765)", CliContextAdapter.intArg("port", 1))
    .option("--read-only", "chỉ đọc: mở DB ở chế độ chỉ đọc (không migrate, không ghi), chỉ có công cụ đọc; không đồng bộ, không tải tệp, không gửi tin")
    .action(async (opts: { http?: boolean; port?: number; readOnly?: boolean }, cmd: Command) => {
      const { paths, log, config } = CliContextAdapter.resolveContext(cmd, { http: !!opts.http, ...(opts.port ? { port: opts.port } : {}), servesHttp: true });
      // QA D1: a missing/short token fails here (exit 78), before the database or any Zalo login; a taken port too (ADR-0005)
      if (opts.http) {
        McpModule.validateHttpConfig(config);
        await McpModule.assertHttpPortFree(config);
      }
      const serve = async (db: Db | (() => Db), archive?: ReadOnlyDatabaseAdapter): Promise<void> => {
        const ctx = McpModule.createContext({
          db, config, log, connect: () => deps.connect(paths, log),
          ...(archive ? { isReadOnly: true, archiveState: () => archive.state() } : {}),
        });
        if (opts.http) {
          const handle = await McpModule.serveHttp(ctx);
          await untilSignal(deps);
          await handle.close();
        } else {
          await McpModule.serveStdio(ctx);
        }
      };
      if (opts.readOnly) {
        const archive = openReadOnlyArchive(config, log);
        if (archive.state().mode === "snapshot" && !archive.state().isMissingRecentWrites) log.info("DB đang mở dạng ảnh chụp chỉ đọc (immutable): tiến trình này không tạo được file -wal/-shm cạnh DB; tự đọc lại khi DB thay đổi");
        try {
          await serve(() => archive.current(), archive);
        } finally {
          archive.close();
        }
      } else {
        await CliContextAdapter.withDatabaseAsync(paths, (db) => serve(db));
      }
      deps.exit(0);
    });

  program.command("daemon")
    .description("Tiến trình chạy nền duy nhất giữ listener Zalo (thay cho `listen`), tự đồng bộ định kỳ, tuỳ chọn MCP HTTP trên 127.0.0.1")
    .option("--http", "bật MCP HTTP (ghi đè http.enabled trong config)")
    .option("--port <n>", "cổng HTTP", CliContextAdapter.intArg("port", 1))
    .option("--launchd", "chạy dưới launchd (plist mẫu): lỗi cấu hình/phiên → ghi log rồi thoát 0 (không bị chạy lại liên tục); listener đang bận → chờ thay vì thoát 4")
    .action(async (opts: { http?: boolean; port?: number; launchd?: boolean }, cmd: Command) => {
      let log: Logger = LoggerAdapter.createLogger("info");
      let code: number;
      // ADR-0008: under launchd a stop by signal (kill, Activity Monitor) exits non-zero, so KeepAlive starts the
      // listener again; launchd's own bootout (logout, reinstall) unloads the job first, so nothing restarts then
      let signalled: string | null = null;
      try {
        const c = CliContextAdapter.resolveContext(cmd, { ...(opts.http ? { http: true } : {}), ...(opts.port ? { port: opts.port } : {}), servesHttp: true });
        log = c.log;
        // QA D1: token and settings checked before the database, the lease and the login
        if (c.config.http.enabled) McpModule.validateHttpConfig(c.config);
        code = await CliContextAdapter.withDatabaseAsync(c.paths, async (db) => {
          const outcome = await DaemonModule.run({
            db, config: c.config, log, connect: () => deps.connect(c.paths, log), waitForListener: !!opts.launchd, loginBackoff: !!opts.launchd,
            onStop: (stop) => deps.onSignal((sig) => {
              log.info(`Nhận ${sig}`);
              signalled = sig;
              stop();
            }),
            onSessionRefresh: (client) => PersistSessionUseCase.execute(client, c.paths, log),
            ...(deps.sleep ? { sleep: deps.sleep } : {}),
          });
          if (outcome.status === "blocked") {
            log.error(outcome.message);
            return EXIT_LISTEN_BLOCKED;
          }
          if (outcome.summary?.stopReason === "gave_up") return 3;
          if (opts.launchd && signalled !== null) {
            log.info(`Dừng vì ${signalled}: thoát mã ${EXIT_STOPPED_BY_SIGNAL} để launchd chạy lại (nếu job vẫn còn cài). Muốn dừng hẳn: Đăng xuất.`);
            return EXIT_STOPPED_BY_SIGNAL;
          }
          return 0;
        });
      } catch (err) {
        // under launchd (KeepAlive SuccessfulExit=false) a non-zero exit means "start me again in 60 s";
        // a bad config or a dead session cannot heal by itself, so log it and exit 0 (ADR-0003)
        if (!opts.launchd || exitCodeFor(err) === 1) throw err;
        log.error(`${SecretRedactionService.redactText((err as Error).message)}`);
        const instance = instanceOf(cmd);
        // the process exits 0 on purpose (ADR-0003): say so, never an exit code it does not use (QA N3)
        // the fix is on the config page (ADR-0008): a QR login, or Bật lại, reinstalls the job by itself; make exists only in
        // a clone and a kickstart with a refused session fails again, so those stay in docs/development.md (QA 861c61f)
        const page = ProductNameConfig.cliCommand("web", instance);
        const isSession = exitCodeFor(err) === 2;
        log.error(`Lỗi ${isSession ? "phiên đăng nhập" : "cấu hình"} này không tự hết: daemon dừng hẳn và thoát bình thường để launchd KHÔNG chạy lại. `
          + (isSession
            ? `Đăng nhập lại bằng mã QR trên trang cấu hình (${page}): nghe tin nền tự bật lại ngay sau đó.`
            : `Sửa cấu hình rồi mở trang cấu hình (${page}) và bấm Bật lại ở thẻ Nghe tin mới.`));
        code = 0;
      }
      deps.exit(code);
    });

  program.command("init-config")
    .description("Tạo file cấu hình mẫu (có chú thích, mode 0600) tại ~/.config/zano-relay/config.yaml hoặc --config. Instance mới: dùng `instance create <tên>`")
    .option("--force", "ghi đè file đã có")
    .action((opts: { force?: boolean }, cmd: Command) => {
      const g = cmd.optsWithGlobals<{ instance?: string; config?: string; dataDir?: string }>();
      const instance = AppConfig.resolveInstance({ instance: g.instance });
      // a named instance needs a unique port and its data-dir marker: `instance create` does both (ADR-0005)
      if (!instance.isDefault) throw new ConfigError(`Instance "${instance.name}": dùng \`${NPX_COMMAND} instance create ${instance.name}\` thay cho init-config.`);
      const target = AppConfig.configPath({ instance: g.instance, config: g.config });
      // the same rule as every command (the file being written has no data_dir yet), written out as an
      // absolute path so every process reads the same database
      const { dataDir } = DataPathConfig.chooseDataDir({ flag: g.dataDir });
      const res = AppConfig.writeExampleConfig(target.path, dataDir, !!opts.force);
      deps.out(`${res.overwritten ? "Đã ghi đè" : "Đã tạo"} ${res.path} (mode 0600), data_dir: ${dataDir}. Gửi tin đang TẮT; xem phần send: trong file để bật.`);
    });
}

function buildProgram(deps: CliDeps = defaultDeps): Command {
  const program = new Command();
  program
    .name(NPX_COMMAND)
    .description("Zano-relay: kéo tin nhắn Zalo cá nhân vào SQLite bằng zca-js (API Zalo KHÔNG chính thức — dùng có rủi ro).")
    .option("-d, --data-dir <dir>", "thư mục dữ liệu (db, session, QR). Mặc định $ZANO_RELAY_DATA_DIR, data_dir trong config.yaml, hoặc ~/.local/share/zano-relay")
    .option("--instance <name>", "instance (một tài khoản Zalo, ADR-0005). Mặc định $ZANO_RELAY_INSTANCE, hoặc instance mặc định")
    .option("--config <file>", "file cấu hình YAML. Mặc định $ZANO_RELAY_CONFIG hoặc config.yaml của instance (~/.config/zano-relay/config.yaml cho instance mặc định)")
    .option("-v, --verbose", "log chi tiết (đã che cookie/token)")
    .showHelpAfterError();

  // feature registrations: removing a feature = deleting its folder and its line here
  // `login` refuses without --force on the same evidence `instance status` shows (QA F4 nit)
  // `logout` stops and removes the background listener (its launchd job, ADR-0008) before the session is deleted
  SessionHandler.register(program, deps, {
    sessionCheck: (paths, logFile) => InstanceModule.sessionCheckOf(paths, logFile),
    stopDaemon: (config) => DaemonLaunchdModule.stopForLogout(config, deps),
  });
  AccountSyncHandler.register(program, deps, phoneSyncByDaemon(deps));
  // `listen` runs the webhook beside its listener; wired here so sync never imports notification (ADR-0004)
  const webhookCompanion: ListenerCompanionFactory = (db, config, log) => new RunWebhookUseCase(db, config.notify, config.instance.name, log);
  ListenerHandler.register(program, deps, webhookCompanion);
  StatsHandler.register(program, deps);
  ExportHandler.register(program, deps);
  MessageSearchHandler.register(program, deps);
  AllowlistHandler.register(program, deps);
  SendSettingsHandler.register(program, deps);
  SendPolicyHandler.register(program, deps, {
    ensureImported: (db, config, log) => new ImportAllowlistUseCase(db, log, config.send.allowlist).executeAll(),
    onBlocked: (db, key) => DiscardBlockedDraftsUseCase.execute(db, key),
  });
  WebhookHandler.register(program, deps);
  PingTargetHandler.register(program, deps);
  InstanceModule.register(program, deps);
  UiModule.register(program, deps);
  AgentAppHandler.register(program, deps, AgentAppLocatorAdapter.defaultDeps);
  DaemonLaunchdModule.register(program, deps);
  DeleteDataModule.register(program, deps);
  registerDatabaseCommands(program, deps);
  registerServerCommands(program, deps);
  return program;
}

/** The instance this command runs as; the default one when the name itself is the problem. */
function instanceOf(cmd: Command): { name: string; isDefault: boolean } {
  try {
    const i = AppConfig.resolveInstance({ instance: cmd.optsWithGlobals<{ instance?: string }>().instance });
    return { name: i.name, isDefault: i.isDefault };
  } catch {
    return { name: DEFAULT_INSTANCE, isDefault: true };
  }
}

/**
 * Exit code for an error that ends a command (ADR-0003): 78 (EX_CONFIG) = ConfigError or
 * HttpConfigError only (a named instance clashing with another one is a ConfigError, ADR-0005), 2 = SessionExpiredError (no session, expired, or a fake-client session;
 * run `login`), 1 = LoginUnavailableError (Zalo unreachable at login: launchd retries, ADR-0004 §7) and
 * anything else, including command-line usage errors and HttpPortInUseError (may be transient; checked before the
 * login, so launchd's retries never log in to Zalo).
 * 3 (listener gave up) and 4 (listener held elsewhere) are returned by listen/daemon themselves.
 */
function exitCodeFor(err: unknown): number {
  if (err instanceof ConfigError || err instanceof HttpConfigError) return 78;
  if (err instanceof LoginUnavailableError || err instanceof HttpPortInUseError) return 1;
  if (err instanceof SessionExpiredError) return 2;
  return 1;
}

/** Process entry: owner-only umask, run the program, map errors to exit codes (exitCodeFor). */
async function main(argv: string[]): Promise<void> {
  // Everything this process creates (db, -wal/-shm, session, QR, exports) is owner-only.
  process.umask(0o077);
  try {
    await buildProgram().parseAsync(argv);
  } catch (err) {
    const message = SecretRedactionService.redactText(err instanceof Error ? err.message : String(err));
    process.stderr.write(`Lỗi: ${message}\n`);
    process.exitCode = exitCodeFor(err);
  }
}

export const CliModule = { buildProgram, defaultDeps, exitCodeFor, main } as const;
