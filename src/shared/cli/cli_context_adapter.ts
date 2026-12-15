import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { InvalidArgumentError } from "commander";
import { DatabaseAdapter, type Db } from "../../core/database/database_adapter.ts";
import { MigrationAdapter } from "../../core/database/migration_adapter.ts";
import { PrivateFileAdapter } from "../../core/filesystem/private_file_adapter.ts";
import { LoggerAdapter, type Logger } from "../../core/logging/logger_adapter.ts";
import type { LaunchdJobState } from "../../core/process/launchd_adapter.ts";
import { TimeService } from "../../core/time/time_service.ts";
import { AppConfig, type ResolvedConfig } from "../config/app_config.ts";
import type { Paths } from "../config/data_path_config.ts";
import { InstanceRegistryAdapter } from "../config/instance_registry_adapter.ts";
import type { ZaloClient } from "../zalo/zalo_client_model.ts";

/** What every CLI command handler receives from bootstrap (real implementations or test doubles). */
export interface CliDeps {
  /** Log in with the saved session. Default: zca-js `Zalo.login()`. */
  connect(paths: Paths, log: Logger): Promise<ZaloClient>;
  /** Interactive QR login. Default: zca-js `Zalo.loginQR()`. */
  loginQr(paths: Paths, log: Logger, terminalQr: boolean): Promise<ZaloClient>;
  out(text: string): void;
  /** Install SIGINT/SIGTERM handlers; returns an uninstall function. */
  onSignal(handler: (sig: string) => void): () => void;
  /**
   * End the process once `listen` has stopped and the db is closed. A zca-js retry timer
   * (retryOnClose) is not cancelled by listener.stop() and would otherwise keep the process
   * alive with a stray socket. Default: flush stdout, then process.exit(code).
   */
  exit(code: number): void;
  /** Sleep used by the shared Zalo pacer (test seam; default: a real timer). */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Read-only `launchctl print` of a label for `instances`, `instance status` and `web` (test seam; default: launchctl).
   * Raw: whose job it is is decided by LaunchdJobConfig (ADR-0007 §17).
   */
  launchdJobState?: (label: string) => Promise<LaunchdJobState | null>;
  /** Port availability for `instance create` (test seam; default: a throwaway bind on 127.0.0.1). */
  isPortFree?: (host: string, port: number) => Promise<boolean>;
  /** `launchctl kickstart -k` for the config UI's daemon restart (test seam; default: launchctl). */
  launchdKickstart?: (label: string) => Promise<{ code: number } | null>;
  /** `launchctl bootstrap gui/<uid> <plist>` for the background listener's autostart (test seam; default: launchctl, ADR-0008). */
  launchdBootstrap?: (plistFile: string) => Promise<{ code: number } | null>;
  /** `launchctl bootout gui/<uid>/<label>` for the autostart's reinstall, logout and uninstall (test seam; default: launchctl). */
  launchdBootout?: (label: string) => Promise<{ code: number } | null>;
  /** Read one secret line from a hidden prompt or a pipe (test seam; default: SecretInputAdapter). */
  readSecret?: (prompt: string) => Promise<string>;
  /** Open a URL in the browser (test seam; default: `open <url>`). */
  openUrl?: (url: string) => Promise<boolean>;
}

/** Global options declared on the root program. */
export interface GlobalOpts { instance?: string | undefined; dataDir?: string | undefined; verbose?: boolean | undefined; config?: string | undefined }

const intArg = (name: string, min = 0) => (v: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) throw new InvalidArgumentError(`${name} phải là số nguyên ≥ ${min}`);
  return n;
};

const timeArg = (v: string): number => {
  try {
    return TimeService.parseTime(v);
  } catch (err) {
    throw new InvalidArgumentError((err as Error).message);
  }
};

/** A range start (`--since`): every timeArg form, no cap on how far back, plus `all` (TimeService.parseSince). */
const sinceArg = (v: string): number => {
  try {
    return TimeService.parseSince(v);
  } catch (err) {
    throw new InvalidArgumentError((err as Error).message);
  }
};

/**
 * A named instance must exist (ADR-0005) unless an explicit --config / $ZANO_RELAY_CONFIG is given: that is the
 * caller's choice and is not second-guessed (a missing one is already an error).
 */
function assertInstanceExists(config: ResolvedConfig): void {
  if (config.source.path === config.instance.configFile) InstanceRegistryAdapter.assertCreated(config.instance);
}

/**
 * Config, paths and logger for a command (instance: --instance > $ZANO_RELAY_INSTANCE > default; data dir:
 * --data-dir > $ZANO_RELAY_DATA_DIR > config.yaml data_dir > the instance's default). Refuses a data dir that
 * belongs to another instance (ADR-0005) before anything opens it; warns when an existing data dir is readable by
 * others, and once when an old ./data folder sits in the working directory.
 */
function resolveContext(
  cmd: Command,
  /** `servesHttp`: this command binds the HTTP port when `http.enabled` (daemon, mcp --http), so it is checked against other instances */
  extra: { http?: boolean; port?: number; servesHttp?: boolean } = {},
  cwd: string = process.cwd(),
): { paths: Paths; log: Logger; config: ResolvedConfig } {
  return resolveInstanceContext(cmd.optsWithGlobals<GlobalOpts>(), extra, cwd);
}

/** resolveContext for options given directly (the config UI opens several instances in one process, ADR-0007 §2). */
function resolveInstanceContext(
  g: GlobalOpts,
  extra: { http?: boolean; port?: number; servesHttp?: boolean } = {},
  cwd: string = process.cwd(),
): { paths: Paths; log: Logger; config: ResolvedConfig } {
  const log = LoggerAdapter.createLogger(g.verbose ? "debug" : "info");
  const config = AppConfig.loadAppConfig({ instance: g.instance, config: g.config, dataDir: g.dataDir, http: extra.http, port: extra.port });
  const paths = config.paths;
  assertInstanceExists(config);
  // ADR-0005: another instance's config pointing at the same data dir (or port), then the data dir's own marker
  InstanceRegistryAdapter.assertNoClash(config, { servesHttp: !!extra.servesHttp && config.http.enabled, warn: (m) => log.warn(m) });
  InstanceRegistryAdapter.claimDataDir(config.instance, paths.dataDir);
  const oldDir = path.join(cwd, "data");
  if (config.instance.isDefault && config.source.dataDir === "default" && oldDir !== paths.dataDir && fs.existsSync(oldDir)) {
    log.warn(`Dữ liệu giờ nằm ở ${paths.dataDir} (không còn ./data); dùng --data-dir ./data hoặc data_dir trong config.yaml nếu muốn dùng thư mục cũ.`);
  }
  const loose = PrivateFileAdapter.looseDirMode(paths.dataDir);
  if (loose) log.warn(`Thư mục dữ liệu ${paths.dataDir} có quyền ${loose} (người khác đọc được). Nên chạy: chmod 700 "${paths.dataDir}"`);
  return { paths, log, config };
}

/** Open + migrate the database, run fn, always close. */
function withDatabase<T>(paths: Paths, fn: (db: Db) => T): T {
  const db = DatabaseAdapter.openDatabase(paths.dbFile);
  try {
    MigrationAdapter.migrate(db);
    return fn(db);
  } finally {
    db.close();
  }
}

/** Open + migrate the database, await fn, always close (for commands that talk to Zalo). */
async function withDatabaseAsync<T>(paths: Paths, fn: (db: Db) => Promise<T>): Promise<T> {
  const db = DatabaseAdapter.openDatabase(paths.dbFile);
  try {
    MigrationAdapter.migrate(db);
    return await fn(db);
  } finally {
    db.close();
  }
}

/** Shared plumbing for CLI command handlers. */
export const CliContextAdapter = { resolveContext, resolveInstanceContext, withDatabase, withDatabaseAsync, intArg, timeArg, sinceArg } as const;
