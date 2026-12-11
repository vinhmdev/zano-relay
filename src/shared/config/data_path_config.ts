import os from "node:os";
import path from "node:path";
import { MACHINE_NAME, ProductNameConfig } from "./product_name_config.ts";

/** The database file inside a data dir (ADR-0006). */
export const DB_FILE_NAME = `${MACHINE_NAME}.db`;

export interface Paths {
  dataDir: string;
  dbFile: string;
  sessionFile: string;
  qrFile: string;
}

/**
 * The per-user default data dir, the same for every command and every working directory, so
 * `login`, `sync`, the daemon and agent-spawned MCP processes always share one database
 * (ADR-0003, renamed by ADR-0006). Created with mode 0700 on first use.
 */
function defaultDataDir(home: string = os.homedir()): string {
  return path.join(home, ".local", "share", MACHINE_NAME);
}

/** The files inside a data dir; the database is `zano-relay.db`. */
function pathsFor(dataDir: string): Paths {
  return {
    dataDir,
    dbFile: path.join(dataDir, DB_FILE_NAME),
    sessionFile: path.join(dataDir, "session.json"),
    qrFile: path.join(dataDir, "qr.png"),
  };
}

export type DataDirSource = "flag" | "env" | "config" | "default";

/** `~` and `~/…` → the home dir; anything else unchanged. */
function expandHome(p: string, home: string): string {
  return p === "~" ? home : p.startsWith("~/") ? path.join(home, p.slice(2)) : p;
}

/**
 * THE data-dir rule (ADR-0003), used by every command and by init-config:
 * --data-dir > $ZANO_RELAY_DATA_DIR > data_dir in config.yaml > the per-user
 * default (the instance's own default for a named instance, ADR-0005).
 * `configDataDir` is already absolute (resolved against the config file's folder); flag and env
 * values are resolved against `cwd`, after `~` expansion.
 */
function chooseDataDir(s: {
  flag?: string | undefined; env?: NodeJS.ProcessEnv; configDataDir?: string | undefined; cwd?: string; home?: string;
  /** the instance's own default (ADR-0005); omitted = the default instance's, ~/.local/share/zano-relay */
  fallback?: string | undefined;
}): { dataDir: string; source: DataDirSource } {
  const home = s.home ?? os.homedir();
  const cwd = s.cwd ?? process.cwd();
  const envDir = ProductNameConfig.readEnv(s.env ?? process.env, "DATA_DIR");
  const given = (p: string): string => path.resolve(cwd, expandHome(p, home));
  if (s.flag) return { dataDir: given(s.flag), source: "flag" };
  if (envDir) return { dataDir: given(envDir), source: "env" };
  if (s.configDataDir) return { dataDir: s.configDataDir, source: "config" };
  return { dataDir: s.fallback ?? defaultDataDir(home), source: "default" };
}

/** Data directory layout, the one rule that picks it, and where it defaults to. */
export const DataPathConfig = { chooseDataDir, defaultDataDir, expandHome, pathsFor } as const;
