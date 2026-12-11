import os from "node:os";
import path from "node:path";
import { DataPathConfig } from "./data_path_config.ts";
import { MACHINE_NAME } from "./product_name_config.ts";

/**
 * Named instances (ADR-0005): one Zalo account per instance, one process (daemon) per instance, each with its own
 * config file, data dir, launchd job, log dir and HTTP port. The **default instance** is the setup that existed before
 * instances. Since ADR-0006 every name is Zano-relay's (machine name `zano-relay`): the default instance lives at the
 * root of `zano-relay/` (config, data, logs) with label `local.zano-relay.daemon`, named instances under
 * `zano-relay/instances/<n>`.
 */
export const DEFAULT_INSTANCE = "default";
const ENV_INSTANCE = "ZANO_RELAY_INSTANCE";
/** HTTP MCP port of the default instance (config `http.port` default); `instance create` picks from the next one up. */
export const DEFAULT_HTTP_PORT = 8765;
/** Lowercase letters, digits and dashes, 1–31 characters, starting with a letter or digit. */
const INSTANCE_NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;
/**
 * Names that cannot be a named instance: `default` selects the default instance itself, and `daemon` is kept for the
 * default instance's launchd job, local.zano-relay.daemon.
 */
const RESERVED_NAMES: Record<string, string> = {
  daemon: "dành cho job launchd của instance mặc định",
};
const LAUNCHD_PREFIX = `local.${MACHINE_NAME}`;
/** The default instance's launchd label (Makefile LAUNCHD_LABEL, docs/launchd/local.zano-relay.daemon.plist). */
export const DEFAULT_LAUNCHD_LABEL = `${LAUNCHD_PREFIX}.daemon`;

/** Where one instance lives. Every path is absolute. */
export interface InstanceLayout {
  name: string;
  isDefault: boolean;
  /** config.yaml read when neither --config nor $ZANO_RELAY_CONFIG is given */
  configFile: string;
  /** data dir used when no --data-dir, $ZANO_RELAY_DATA_DIR or config `data_dir` chooses another one */
  dataDir: string;
  launchdLabel: string;
  /** where the launchd job writes daemon.log */
  logDir: string;
}

export type InstanceSource = "flag" | "env" | "default";

/** null when `name` is a valid instance name (or `default`), else why it is not, in Vietnamese. */
function nameProblem(name: string): string | null {
  if (!INSTANCE_NAME.test(name)) return `tên instance "${name}" không hợp lệ: chỉ chữ thường a-z, số và dấu gạch ngang, 1–31 ký tự, bắt đầu bằng chữ hoặc số`;
  const reserved = RESERVED_NAMES[name];
  return reserved ? `tên instance "${name}" được giữ lại (${reserved})` : null;
}

/**
 * --instance > $ZANO_RELAY_INSTANCE > the default instance. Empty values count as not given. Does not validate:
 * the caller reports `nameProblem` with its own error type.
 */
function chooseInstanceName(flag: string | undefined, env: NodeJS.ProcessEnv = process.env): { name: string; source: InstanceSource } {
  if (flag) return { name: flag, source: "flag" };
  const fromEnv = env[ENV_INSTANCE];
  if (fromEnv) return { name: fromEnv, source: "env" };
  return { name: DEFAULT_INSTANCE, source: "default" };
}

/** The folders whose sub-folders are named instances (configs, data dirs and logs). */
function instanceRoots(home: string = os.homedir()): { configRoot: string; dataRoot: string; logRoot: string } {
  return {
    configRoot: path.join(home, ".config", MACHINE_NAME, "instances"),
    dataRoot: path.join(home, ".local", "share", MACHINE_NAME, "instances"),
    logRoot: path.join(home, "Library", "Logs", MACHINE_NAME, "instances"),
  };
}

/**
 * The paths and label of an instance (pinned by tests). The default instance: ~/.config/zano-relay/config.yaml,
 * ~/.local/share/zano-relay, local.zano-relay.daemon, ~/Library/Logs/zano-relay. A named instance `<n>`:
 * ~/.config/zano-relay/instances/<n>/config.yaml, ~/.local/share/zano-relay/instances/<n>, local.zano-relay.<n> and
 * ~/Library/Logs/zano-relay/instances/<n>.
 */
function layoutFor(name: string, home: string = os.homedir()): InstanceLayout {
  if (name === DEFAULT_INSTANCE) {
    return {
      name, isDefault: true, configFile: path.join(home, ".config", MACHINE_NAME, "config.yaml"),
      dataDir: DataPathConfig.defaultDataDir(home), launchdLabel: DEFAULT_LAUNCHD_LABEL,
      logDir: path.join(home, "Library", "Logs", MACHINE_NAME),
    };
  }
  const roots = instanceRoots(home);
  return {
    name, isDefault: false, configFile: path.join(roots.configRoot, name, "config.yaml"),
    dataDir: path.join(roots.dataRoot, name), launchdLabel: `${LAUNCHD_PREFIX}.${name}`,
    logDir: path.join(roots.logRoot, name),
  };
}

/** Instance names, defaults and layout: the one rule that maps a name to its files, label and port range. */
export const InstanceConfig = { nameProblem, chooseInstanceName, layoutFor, instanceRoots } as const;
