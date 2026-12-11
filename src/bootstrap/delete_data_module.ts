/**
 * `delete-data` (owner decision 2026-12-11): delete one instance's data on purpose, for good. Đăng xuất keeps the
 * data; this is the one command that removes it. Composition: instance config and paths (shared), the read-only
 * database and the listener lease (core, sync), the session files and the login lock (identity), and the instance's
 * launchd job and runtime copy (DaemonLaunchdModule). Without --yes it only prints what it would delete.
 */
import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { DatabaseAdapter } from "../core/database/database_adapter.ts";
import { CliContextAdapter, type CliDeps } from "../shared/cli/cli_context_adapter.ts";
import type { ResolvedConfig } from "../shared/config/app_config.ts";
import { NPX_COMMAND, PAGE_COMMAND } from "../shared/config/product_name_config.ts";
import { DeleteSessionFilesUseCase, LoginLockUseCase } from "../domains/identity/session/index.ts";
import { ListenerLeaseRepository } from "../domains/sync/listener_leases/index.ts";
import { SyncRunRepository } from "../domains/sync/sync_runs/index.ts";
import { InstanceConfig } from "../shared/config/instance_config.ts";
import { InstanceRegistryAdapter } from "../shared/config/instance_registry_adapter.ts";
import { DaemonLaunchdModule, type DaemonLaunchdDeps, type ListenerHold } from "./daemon_launchd_module.ts";

/** delete-data would delete data a listener may still use: nothing was deleted. */
class DataInUseError extends Error {
  override name = "DataInUseError";
}

const isInside = (child: string, parent: string): boolean => {
  const rel = path.relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/** ` --instance <name>` for a named instance, "" for the default one (what the owner types). */
const instanceArg = (config: ResolvedConfig): string => (config.instance.isDefault ? "" : ` --instance ${config.instance.name}`);

/** The database and its WAL/SHM files that exist. */
const databaseFiles = (dbFile: string): string[] => [dbFile, `${dbFile}-wal`, `${dbFile}-shm`].filter((f) => fs.existsSync(f));

/**
 * A process that uses the session right now, from the database (read-only; one that cannot be read holds none): a
 * listener holding the lease (`daemon`, `listen`: they take the lease first, then record their `listen` run), or a
 * live `sync` run (a terminal `sync` takes no lease). A `daemon` / `listen` still logging in has neither yet; it can no
 * longer write session.json back, as a refresh only replaces an existing file (PersistSessionUseCase).
 */
function databaseHolder(dbFile: string): string | null {
  if (!fs.existsSync(dbFile)) return null;
  let db;
  try {
    db = DatabaseAdapter.openReadOnlyDatabase(dbFile);
  } catch {
    return null;
  }
  try {
    const lease = new ListenerLeaseRepository(db).liveLeases()[0];
    if (lease) return `một tiến trình đang nghe tin bằng phiên này (${lease.holderKind}, pid ${lease.pid} trên ${lease.hostname})`;
    const run = new SyncRunRepository(db).liveRuns()[0];
    return run ? `một lượt ${run.command} đang chạy (pid ${run.pid ?? "?"}); chờ nó xong hoặc dừng nó (Ctrl+C ở terminal đó)` : null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

/** Refuse (DataInUseError) while a launchd job or a listener may still use the data; the message says what to do. */
async function assertNotInUse(config: ResolvedConfig, d: DaemonLaunchdDeps): Promise<ListenerHold> {
  const hold = await DaemonLaunchdModule.listenerHold(config, d);
  const busy = hold.busy ?? databaseHolder(config.paths.dbFile);
  if (busy) {
    throw new DataInUseError(`Chưa xoá gì: ${busy}. Đăng xuất trước trên trang cấu hình (${PAGE_COMMAND}${instanceArg(config)} → Đăng nhập → `
      + "Đăng xuất), rồi chạy lại lệnh này.");
  }
  return hold;
}

/** Folders whose deletion would reach other instances: `instances/` roots and every other instance's data dir. */
function otherInstancesDirs(config: ResolvedConfig, home: string): string[] {
  const others = InstanceRegistryAdapter.knownInstanceNames(home)
    .filter((n) => n !== config.instance.name)
    .map((n) => {
      const known = InstanceRegistryAdapter.loadInstance(n, home);
      return known.config?.paths.dataDir ?? known.layout.dataDir;
    });
  return [path.join(config.paths.dataDir, "instances"), InstanceConfig.instanceRoots(home).dataRoot, ...others];
}

/**
 * The media folder to delete with the data: only when it sits inside the data dir and neither is, contains nor sits in
 * a folder of another instance (a media.dir pointing at `instances/` would otherwise delete other instances).
 */
function mediaToDelete(config: ResolvedConfig, home: string): { media: string | null; skipped: string | null } {
  const { mediaDir, dataDir } = config.paths;
  if (!isInside(mediaDir, dataDir) || !fs.existsSync(mediaDir)) return { media: null, skipped: null };
  // a root that holds this instance's own data dir (a named instance under instances/) is not another instance's folder
  const others = otherInstancesDirs(config, home).filter((o) => o !== dataDir && !isInside(dataDir, o));
  const overlaps = others.some((o) => o === mediaDir || isInside(o, mediaDir) || isInside(mediaDir, o));
  return overlaps
    ? { media: null, skipped: `Không xoá thư mục media ${mediaDir}: nó chứa, hoặc nằm trong, dữ liệu của instance khác (media.dir trong config).` }
    : { media: mediaDir, skipped: null };
}

/**
 * Check, then list (isConfirmed false) or delete (true) the instance's data: the database (+ -wal/-shm), session.json,
 * session-check.json, qr.png, old session-backup-*.json, the media folder when it is inside the data dir, the
 * instance's own launchd plist (not loaded) and its runtime copy when no other instance runs it. Kept: the config,
 * the instance marker, logs, other instances (their data dirs sit under the default one's `instances/`). Returns the
 * lines to print.
 */
async function execute(config: ResolvedConfig, d: DaemonLaunchdDeps, isConfirmed: boolean): Promise<string[]> {
  const { paths } = config;
  const kept = `Giữ nguyên: config (${config.source.path}), log (${config.instance.logDir}) và các instance khác.`;
  const plan = async () => {
    const hold = await assertNotInUse(config, d);
    const { media, skipped } = mediaToDelete(config, d.home);
    const files = [...databaseFiles(paths.dbFile), ...DeleteSessionFilesUseCase.list(paths)];
    return { hold, media, skipped, files };
  };
  if (!isConfirmed) {
    const { hold, media, skipped, files } = await plan();
    const items = [...files, ...(media ? [`${media}/ (ảnh, tệp đã tải)`] : []), ...(hold.plistFile ? [hold.plistFile] : []),
      ...(hold.runtimeCopy ? [`${hold.runtimeCopy}/ (bản chép chạy nền)`] : [])];
    if (items.length === 0) return [`Instance ${config.instance.name}: không có dữ liệu nào để xoá ở ${paths.dataDir}.`, kept, ...(skipped ? [skipped] : [])];
    return [
      `Instance ${config.instance.name}: lệnh này sẽ xoá hẳn (không giữ bản sao nào):`,
      ...items.map((i) => `  - ${i}`),
      kept,
      ...(skipped ? [skipped] : []),
      `Chưa xoá gì. Để xoá thật: ${NPX_COMMAND} delete-data --yes${instanceArg(config)}`,
    ];
  }
  // under the login lock (LoginInProgressError while a QR login runs), checked again: nothing starts in between
  LoginLockUseCase.acquire(paths.dataDir);
  try {
    const { hold, media, skipped, files } = await plan();
    const removed = await DaemonLaunchdModule.remove(config, d);
    if (removed.isStillRunning) throw new DataInUseError(`Chưa xoá gì: ${removed.message}`);
    for (const f of databaseFiles(paths.dbFile)) fs.rmSync(f, { force: true });
    DeleteSessionFilesUseCase.execute(paths);
    if (media) fs.rmSync(media, { recursive: true, force: true });
    const gone = [...files, ...(media ? [media] : []), ...(hold.plistFile ? [hold.plistFile] : []), ...(hold.runtimeCopy ? [hold.runtimeCopy] : [])];
    if (gone.length === 0) return [`Instance ${config.instance.name}: không có dữ liệu nào để xoá ở ${paths.dataDir}.`, kept, ...(skipped ? [skipped] : [])];
    return [`Instance ${config.instance.name}: đã xoá hẳn:`, ...gone.map((g) => `  - ${g}`), kept,
      `Trang cấu hình hay MCP đang mở cho instance này thì tắt rồi mở lại. Muốn dùng lại: ${PAGE_COMMAND}${instanceArg(config)} rồi đăng nhập.`,
      ...(skipped ? [skipped] : [])];
  } finally {
    LoginLockUseCase.release(paths.dataDir);
  }
}

/** `delete-data [--yes]` for the instance of --instance / ZANO_RELAY_INSTANCE (default: the default instance). */
function register(program: Command, cli: CliDeps): void {
  program.command("delete-data")
    .description("Xoá hẳn dữ liệu của một instance trên máy này (tin nhắn đã lưu, phiên, ảnh QR, tệp đã tải); không có --yes thì chỉ liệt kê. "
      + "Chỉ chạy khi đã đăng xuất")
    .option("--yes", "xoá thật (không có cờ này thì chỉ in ra những gì sẽ bị xoá)")
    .action(async (opts: { yes?: boolean }, cmd: Command) => {
      const { config } = CliContextAdapter.resolveContext(cmd);
      cli.out((await execute(config, DaemonLaunchdModule.defaultDeps(cli), !!opts.yes)).join("\n"));
    });
}

export const DeleteDataModule = { execute, register } as const;
