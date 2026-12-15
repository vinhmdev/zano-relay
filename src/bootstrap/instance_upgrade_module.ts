/**
 * Bringing an instance's database to the running build from the page, when the owner presses Nâng cấp (ADR-0007,
 * "Upgrade on request"): looking at the page never migrates an existing database. Other commands still migrate as they
 * start. The order here is stop the listener, migrate, install it again from this build. Composition root: it composes the migrations, the lease and the launchd autostart.
 */
import { DatabaseAdapter } from "../core/database/database_adapter.ts";
import { MigrationAdapter } from "../core/database/migration_adapter.ts";
import type { Logger } from "../core/logging/logger_adapter.ts";
import { SecretRedactionService } from "../core/logging/secret_redaction_service.ts";
import type { ResolvedConfig } from "../shared/config/app_config.ts";
import { ListenerLeaseRepository } from "../domains/sync/listener_leases/index.ts";
import { DaemonLaunchdModule, type DaemonLaunchdDeps, type ListenerHolder } from "./daemon_launchd_module.ts";

export interface InstanceUpgradeResult {
  appliedMigrationCount: number;
  isListenerReinstalled: boolean;
  /** Vietnamese, for the owner */
  message: string;
}

/** Who holds the instance's listener now, read-only; null = nobody, or a database from before the lease table. */
function holderIn(dbFile: string): ListenerHolder | null {
  const db = DatabaseAdapter.openReadOnlyDatabase(dbFile);
  try {
    const hasLeases = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'listener_leases'").get() !== undefined;
    return hasLeases ? (new ListenerLeaseRepository(db).liveLeases()[0] ?? null) : null;
  } finally {
    db.close();
  }
}

function migrateFile(dbFile: string): number {
  const db = DatabaseAdapter.openDatabase(dbFile);
  try {
    return MigrationAdapter.migrate(db).length;
  } finally {
    db.close();
  }
}

/**
 * Upgrade one instance. Throws DaemonLaunchdError (nothing changed, or the old listener started again) when another
 * process holds the listener, the listener cannot be stopped, or a migration fails. A listener that does not come back
 * afterwards is not an error: the data is upgraded, and the message says what to press.
 */
async function execute(config: ResolvedConfig, d: DaemonLaunchdDeps, log: Logger): Promise<InstanceUpgradeResult> {
  const { dbFile } = config.paths;
  if (!MigrationAdapter.isUpgradeNeeded(dbFile)) {
    return { appliedMigrationCount: 0, isListenerReinstalled: false, message: "Dữ liệu đã dùng được với bản này, không cần nâng cấp." };
  }
  return DaemonLaunchdModule.withListenerStopped(config, d, () => holderIn(dbFile), () => migrateFile(dbFile), async (count, reinstall) => {
    log.info(`Đã nâng cấp dữ liệu của instance ${config.instance.name} (${count} bước).`);
    if (reinstall === null) return { appliedMigrationCount: count, isListenerReinstalled: false, message: "Đã nâng cấp dữ liệu." };
    try {
      const installed = await reinstall();
      log.info(`Nghe tin nền ${installed.label} đã chạy lại bằng bản ${installed.copy.id}.`);
      return { appliedMigrationCount: count, isListenerReinstalled: true, message: "Đã nâng cấp dữ liệu. Nghe tin nền đã chạy lại bằng bản mới." };
    } catch (err) {
      const why = SecretRedactionService.redactText((err as Error).message);
      log.warn(`Đã nâng cấp dữ liệu nhưng chưa cài lại được nghe tin nền: ${why}`);
      const isLoggedOut = (err as { code?: unknown }).code === "session_refused";
      return {
        appliedMigrationCount: count, isListenerReinstalled: false,
        message: isLoggedOut ? `Đã nâng cấp dữ liệu. ${why}` : `Đã nâng cấp dữ liệu, nhưng chưa cài lại được nghe tin nền. Mở Tổng quan rồi bấm Bật lại. Lý do: ${why}`,
      };
    }
  });
}

export const InstanceUpgradeModule = { execute } as const;
