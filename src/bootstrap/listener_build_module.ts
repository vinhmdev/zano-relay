/**
 * Which build the running listener is, compared with the page's (ADR-0007, "An older listener under a newer page"): a
 * listener started by an older build does not follow what the page changes, so the page must not promise that it does.
 * Read-only. Part of the composition root: it compares the launchd job, the lease and the package folders.
 */
import fs from "node:fs";
import path from "node:path";
import { PackageCopyAdapter } from "../core/filesystem/package_copy_adapter.ts";
import { DEFAULT_INSTANCE } from "../shared/config/instance_config.ts";

type RunningBuild = "current" | "older" | "newer" | "unknown";
type UpdateBy = "reinstall" | "login" | "make" | "stop_other";

/** Contract DaemonListenerStatus: the three fields about the build. */
export interface ListenerBuild {
  running_build: RunningBuild | null;
  update_by: UpdateBy | null;
  update_command: string | null;
}

export interface ListenerBuildInput {
  instance: string;
  /** the running package's folder: the build Bật lại installs */
  packageDir: string;
  /** the runtime copies' root; a job that runs one was installed by the page */
  runtimeRoot: string;
  /** the instance's own launchd job; null = its arguments cannot be read */
  job: { isRunning: boolean; pid: number | null; arguments: string[] | null } | null;
  lease: { holderKind: string; pid: number; acquiredAt: number } | null;
  canReinstall: boolean;
}

/** When this process started: a folder rebuilt before that holds the code this process runs. */
const STARTED_AT = Date.now() - process.uptime() * 1000;
const CLI_JS = path.join("dist", "cli.js");
const NOT_RUNNING: ListenerBuild = { running_build: null, update_by: null, update_command: null };

const mtimeOf = (file: string): number => fs.statSync(file).mtimeMs;

/** A runtime copy is compared with its dependencies; a checkout by its own files (its lock file pins other versions than npx gets). */
type Scope = "whole" | "own_files";

/** The last id of each folder: the card is read every few seconds, and an id hashes every file of the build. */
const ids = new Map<string, { key: string; id: string }>();
function idOf(packageDir: string, scope: Scope): string {
  const key = [CLI_JS, "package.json"].map((f) => mtimeOf(path.join(packageDir, f))).join("/");
  const known = ids.get(`${scope}:${packageDir}`);
  if (known?.key === key) return known.id;
  const id = scope === "whole" ? PackageCopyAdapter.identify(packageDir) : PackageCopyAdapter.identifyOwnFiles(packageDir);
  ids.set(`${scope}:${packageDir}`, { key, id });
  return id;
}

/** Version numbers first, then the number of migrations: what tells two builds apart in time. */
function ageOf(packageDir: string): number[] {
  const { version = "0" } = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf8")) as { version?: string };
  const numbers = (version.split("-")[0] ?? "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const migrations = path.join(packageDir, "migrations");
  return [0, 1, 2].map((i) => numbers[i] ?? 0).concat(fs.existsSync(migrations) ? fs.readdirSync(migrations).filter((f) => f.endsWith(".sql")).length : 0);
}

function isNewer(a: readonly number[], b: readonly number[]): boolean {
  const at = a.findIndex((n, i) => n !== b[i]);
  return at >= 0 && (a[at] ?? 0) > (b[at] ?? 0);
}

function compare(dir: string, isCopy: boolean, o: ListenerBuildInput): RunningBuild {
  const scope = isCopy ? "whole" : "own_files";
  try {
    if (idOf(dir, scope) !== idOf(o.packageDir, scope)) return isNewer(ageOf(dir), ageOf(o.packageDir)) ? "newer" : "older";
    // same files, but a process keeps the code it started with: the listener started before this build, the page after it
    const builtAt = mtimeOf(path.join(dir, CLI_JS));
    return !isCopy && o.lease !== null && o.lease.acquiredAt < builtAt && STARTED_AT > builtAt ? "older" : "current";
  } catch {
    return "unknown";
  }
}

const shellWord = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);

/** What a developer runs in the checkout their job was installed from; a checkout already at the page's build only needs the restart. */
function makeCommand(dir: string, o: ListenerBuildInput): string {
  let isPulled = false;
  try {
    isPulled = idOf(dir, "own_files") === idOf(o.packageDir, "own_files");
  } catch {
    // unreadable: pull and build again
  }
  const name = o.instance === DEFAULT_INSTANCE ? "" : ` NAME=${o.instance}`;
  return [`cd ${shellWord(dir)}`, ...(isPulled ? [] : ["git pull", "make install"]), `make daemon-install${name}`].join(" && ");
}

function describe(o: ListenerBuildInput): ListenerBuild {
  // a phone sync holds the listener for a moment and sends no notification
  const holder = o.lease?.holderKind === "phone_sync" ? null : o.lease;
  const isOwnJob = o.job?.isRunning === true && (o.job.pid === null || holder === null || holder.pid === o.job.pid);
  if (o.job === null) return { ...NOT_RUNNING, running_build: "unknown" };
  if (!isOwnJob) return holder === null ? NOT_RUNNING : { running_build: "unknown", update_by: "stop_other", update_command: null };
  const cli = o.job.arguments?.find((a) => a.endsWith(`${path.sep}${CLI_JS}`));
  const dir = cli === undefined ? null : path.dirname(path.dirname(cli));
  const isCopy = dir !== null && dir.startsWith(`${o.runtimeRoot}${path.sep}`);
  const build = dir === null ? "unknown" : compare(dir, isCopy, o);
  if (build === "current" || build === "newer") return { ...NOT_RUNNING, running_build: build };
  if (dir !== null && !isCopy && fs.existsSync(path.join(dir, ".git")) && fs.existsSync(path.join(dir, "Makefile"))) {
    return { running_build: build, update_by: "make", update_command: makeCommand(dir, o) };
  }
  return { running_build: build, update_by: o.canReinstall ? "reinstall" : "login", update_command: null };
}

export const ListenerBuildModule = { describe } as const;
