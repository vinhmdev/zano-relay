import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LaunchdJobSpec, LaunchdJobState, LaunchdKnownState } from "../../core/process/launchd_adapter.ts";
import { AppConfig, type ConfigFlags } from "./app_config.ts";
import { DataPathConfig } from "./data_path_config.ts";
import { MACHINE_NAME } from "./product_name_config.ts";

/** The two files that make an instance what it is: the config it reads and the data dir it writes. */
export interface InstanceFiles {
  configFile: string;
  dataDir: string;
}

/**
 * The state shown for one instance. `state` is null off macOS, and also when the label's state cannot be read or it has a
 * job whose arguments cannot be read (`isJobUnreadable`: shown as unknown, never restarted). `isLabelUsedElsewhere` = a job with
 * the label runs another config or data dir.
 */
export interface OwnLaunchdState {
  state: LaunchdKnownState | null;
  isLabelUsedElsewhere: boolean;
  isJobUnreadable: boolean;
}

/** Whose a loaded job is: this instance's, another config's, or unknown (its arguments cannot be read). */
type JobOwner = "ours" | "other" | "unknown";

/** The global options that name the files (`--instance x`, `--instance=x`, `-d dir`, `-ddir`). */
const FLAG_KEYS: Record<string, keyof Pick<ConfigFlags, "instance" | "config" | "dataDir">> = {
  "--instance": "instance", "--config": "config", "--data-dir": "dataDir", "-d": "dataDir",
};

/** The global short options that take no value (`-v`, commander's `-h`); `-d` is the only one with a value. */
const SHORT_BOOLEANS = new Set(["v", "h"]);

/** The CLI's own argument: `<repo>/dist/cli.js` (the plist template), `src/cli.ts`, or the `zano-relay` bin / package. */
const ENTRY_NAMES = new Set(["cli.js", "cli.ts", MACHINE_NAME]);

/**
 * The file-naming options of a job's arguments, read like commander reads them, or null when they cannot be read
 * (fail closed: the job is then unknown, never ours). Recognised:
 * - the CLI's entry anywhere (`node <repo>/dist/cli.js …`, `/usr/local/bin/zano-relay …`, `npx github:…/zano-relay …`);
 *   only the arguments after it are read. No entry → null.
 * - `--instance`, `--config`, `--data-dir` as `--x v` or `--x=v`, before or after the command name;
 * - `-d v`, `-dv`, and clusters of the global short options (`-vd v`, `-vdv`, `-v`, `-h`); any other short option → null;
 * - other long options (the command's `--launchd`, `--http`, `--port n`) and positional arguments are skipped;
 * - `--` ends the options; a value-taking option with nothing after it → null.
 */
function flagsOf(args: readonly string[]): ConfigFlags | null {
  const entry = args.findIndex((a) => ENTRY_NAMES.has(path.basename(a)));
  if (entry < 0) return null;
  const flags: ConfigFlags = {};
  for (let i = entry + 1; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--") break;
    let name: string;
    let value: string | undefined;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      name = eq > 0 ? arg.slice(0, eq) : arg;
      if (!FLAG_KEYS[name]) continue;
      value = eq > 0 ? arg.slice(eq + 1) : args[++i];
    } else if (arg.startsWith("-") && arg.length > 1) {
      // a short cluster: booleans first, then at most one `d` that takes the rest of the cluster or the next argument
      let j = 1;
      while (j < arg.length && SHORT_BOOLEANS.has(arg[j] ?? "")) j++;
      if (j === arg.length) continue;
      if (arg[j] !== "d") return null;
      name = "-d";
      value = j + 1 < arg.length ? arg.slice(j + 1) : args[++i];
    } else {
      continue;
    }
    if (value === undefined) return null;
    const key = FLAG_KEYS[name];
    if (key) flags[key] = value;
  }
  return flags;
}

/**
 * `p` after symlinks (`/tmp` → `/private/tmp`). A path that does not exist yet (no config.yaml, no data dir) keeps
 * its missing tail on the real path of its deepest existing folder, so the same file named through a link and through
 * its real path compares equal (QA f61147f finding 5).
 */
function canonical(p: string): string {
  const abs = path.resolve(p);
  const missing: string[] = [];
  for (let dir = abs; ; dir = path.dirname(dir)) {
    try {
      return path.join(fs.realpathSync(dir), ...missing);
    } catch {
      // not there (yet): try its parent
    }
    if (path.dirname(dir) === dir) return abs;
    missing.unshift(path.basename(dir));
  }
}

/**
 * The config file a job will read, resolved by the CLI's own rule (--config > $ZANO_RELAY_CONFIG > the instance's
 * config.yaml) from its arguments and environment, against the job's home: its `HOME` variable if the plist sets one,
 * else `userHome` (what launchd gives a LaunchAgent: the user's home in the password database). null when the
 * arguments are missing, cannot be read (`flagsOf`) or name no valid instance.
 */
function configFileOf(job: LaunchdJobSpec, userHome: string): { file: string; flags: ConfigFlags; env: Record<string, string>; home: string; cwd: string } | null {
  const flags = job.arguments ? flagsOf(job.arguments) : null;
  if (!flags) return null;
  const env = job.environment;
  const home = env.HOME || userHome;
  const cwd = job.workingDirectory ?? "/";
  try {
    return { file: AppConfig.configPath(flags, { env, home, cwd }).path, flags, env, home, cwd };
  } catch {
    return null;
  }
}

/**
 * Is this loaded job the instance's own (ADR-0007 §17)? Only when its arguments and environment resolve to the same
 * config file and the same data dir (both compared after realpath). The label alone proves nothing: launchd's
 * `gui/<uid>` domain is per macOS user, so a temp HOME, a `--data-dir` scratch run or another worktree would
 * otherwise see (and restart) the owner's live daemon. A job whose arguments cannot be read is unknown, never ours
 * (fail closed).
 */
function ownerOf(job: LaunchdJobSpec | undefined, ours: InstanceFiles, userHome: string = os.userInfo().homedir): JobOwner {
  if (!job) return "unknown";
  const resolved = configFileOf(job, userHome);
  if (!resolved) return "unknown";
  if (canonical(resolved.file) !== canonical(ours.configFile)) return "other";
  // the same config file: its data_dir, unless the job's own --data-dir / $ZANO_RELAY_DATA_DIR say otherwise
  let dataDir: string;
  try {
    dataDir = AppConfig.loadAppConfig(resolved.flags, { env: resolved.env, home: resolved.home, cwd: resolved.cwd }).paths.dataDir;
  } catch {
    // an unreadable config: only the overrides and the instance's default are known
    const instance = AppConfig.resolveInstance(resolved.flags, { env: resolved.env, home: resolved.home });
    dataDir = DataPathConfig.chooseDataDir({ flag: resolved.flags.dataDir, env: resolved.env, cwd: resolved.cwd, home: resolved.home, fallback: instance.dataDir }).dataDir;
  }
  return canonical(dataDir) === canonical(ours.dataDir) ? "ours" : "other";
}

/** Is this loaded job the instance's own (`ownerOf` is "ours")? */
function isJobFor(job: LaunchdJobSpec | undefined, ours: InstanceFiles, userHome?: string): boolean {
  return ownerOf(job, ours, userHome) === "ours";
}

/**
 * The launchd state to show for an instance: the job's own state when it is the instance's; "not installed for this
 * instance" when it runs another config (never its pid or running state); unknown (state null) when launchd's answer or
 * its arguments cannot be read. Only the first is ever restarted. Job details (arguments, environment) are dropped either way.
 */
function ownState(state: LaunchdJobState | null, ours: InstanceFiles, userHome?: string): OwnLaunchdState {
  const none = { loaded: false, running: false, pid: null };
  if (state === null) return { state: null, isLabelUsedElsewhere: false, isJobUnreadable: false };
  if (state.isUnknown) return { state: null, isLabelUsedElsewhere: false, isJobUnreadable: true };
  if (!state.loaded) return { state: none, isLabelUsedElsewhere: false, isJobUnreadable: false };
  const owner = ownerOf(state.job, ours, userHome);
  if (owner === "unknown") return { state: null, isLabelUsedElsewhere: false, isJobUnreadable: true };
  if (owner === "other") return { state: none, isLabelUsedElsewhere: true, isJobUnreadable: false };
  return { state: { loaded: true, running: state.running, pid: state.pid }, isLabelUsedElsewhere: false, isJobUnreadable: false };
}

/**
 * Where the daemon's autostart keeps the package copies launchd runs (ADR-0008):
 * `~/Library/Application Support/zano-relay/runtime/<version>-<hash>`. Never under ~/Desktop, ~/Documents or
 * ~/Downloads (a LaunchAgent reading files there hangs in open() without a TCC grant), and never in an npx cache
 * that `npm cache clean` empties.
 */
function runtimeRoot(home: string = os.homedir()): string {
  return path.join(home, "Library", "Application Support", MACHINE_NAME, "runtime");
}

/** The LaunchAgent plist of a label: `~/Library/LaunchAgents/<label>.plist`. */
function plistFile(label: string, home: string = os.homedir()): string {
  return path.join(home, "Library", "LaunchAgents", `${label}.plist`);
}

/** Folders a LaunchAgent cannot read without a TCC grant (it hangs in open()), relative to home. */
const TCC_FOLDERS = ["Desktop", "Documents", "Downloads"];

/** The TCC-protected folder `p` lies in (`~/Desktop`…), or null. */
function tccFolderOf(p: string, home: string = os.homedir()): string | null {
  const real = canonical(p);
  for (const folder of TCC_FOLDERS) {
    const root = canonical(path.join(home, folder));
    if (real === root || real.startsWith(`${root}${path.sep}`)) return `~/${folder}`;
  }
  return null;
}

/** Which launchd job belongs to which instance (ADR-0007 §17), and where the autostart's files live (ADR-0008). */
export const LaunchdJobConfig = { isJobFor, ownState, runtimeRoot, plistFile, tccFolderOf } as const;
