import { execFile } from "node:child_process";

/**
 * What a loaded job runs, as `launchctl print` shows it: enough to tell which config and data dir it will read
 * (ADR-0007 §17). `arguments` null = the output had no `arguments` block (unknown: callers treat it as not theirs).
 */
export interface LaunchdJobSpec {
  plistPath: string | null;
  arguments: string[] | null;
  /** the job's own `environment` block (EnvironmentVariables of the plist plus launchd's few); may hold secrets: never print it */
  environment: Record<string, string>;
  workingDirectory: string | null;
}

/** A launchd job as `launchctl print` shows it; `loaded` false = no such job in the user's GUI domain (exit 113 only). */
export interface LaunchdKnownState {
  isUnknown?: false;
  loaded: boolean;
  running: boolean;
  pid: number | null;
  /** `last exit code` of a loaded job (null: never exited, or not shown); absent when not loaded */
  lastExitCode?: number | null;
  /** what the loaded job runs; absent when not loaded */
  job?: LaunchdJobSpec;
}

/**
 * What launchd says about a label. `isUnknown` = `launchctl print` failed for another reason than "no such job" (timeout,
 * exit 5…): a job may be loaded or not. It has no `loaded`, so every reader has to say what it does then; only this
 * adapter makes it.
 */
export type LaunchdJobState = LaunchdKnownState | { isUnknown: true };

/** `launchctl print`'s exit code for "Could not find service": the only failure that means the job is not loaded. */
const EXIT_NO_SUCH_SERVICE = 113;

/** Runs `launchctl <args>`; resolves with the exit code and stdout (test seam). The timeout covers bootout's wait for the job to stop. */
export type LaunchctlRunner = (args: string[]) => Promise<{ code: number; stdout: string }>;

const runLaunchctl: LaunchctlRunner = (args) => new Promise((resolve) => {
  execFile("launchctl", args, { timeout: 15_000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
    const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0;
    resolve({ code, stdout: String(stdout) });
  });
});

/** The lines of a top-level `\t<name> = {` … `\t}` block, without their indentation; null when there is none. */
function block(stdout: string, name: string): string[] | null {
  const lines = stdout.split("\n");
  const start = lines.findIndex((l) => l === `\t${name} = {`);
  if (start < 0) return null;
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line === "\t}") return out;
    out.push(line.replace(/^\t\t/, ""));
  }
  return null;
}

const field = (stdout: string, name: string): string | null => new RegExp(`^\\t${name} = (.+)$`, "m").exec(stdout)?.[1] ?? null;

/** The job details of `launchctl print` output (only the top-level fields; nested blocks are ignored). */
function parseJob(stdout: string): LaunchdJobSpec {
  const environment: Record<string, string> = {};
  for (const line of block(stdout, "environment") ?? []) {
    const m = /^(\S+) => (.*)$/.exec(line);
    if (m?.[1] !== undefined) environment[m[1]] = m[2] ?? "";
  }
  return { plistPath: field(stdout, "path"), arguments: block(stdout, "arguments"), environment, workingDirectory: field(stdout, "working directory") };
}

/**
 * Read-only: `launchctl print gui/<uid>/<label>`. Never loads, starts or stops anything. null when launchd is not
 * available (not macOS). Says nothing about whose job it is: a label is per macOS user, not per HOME or checkout, so
 * callers decide with `LaunchdJobConfig` (ADR-0007 §17).
 */
async function jobState(label: string, run: LaunchctlRunner = runLaunchctl, platform: string = process.platform, uid: number = process.getuid?.() ?? 0): Promise<LaunchdJobState | null> {
  if (platform !== "darwin") return null;
  const { code, stdout } = await run(["print", `gui/${uid}/${label}`]);
  if (code === EXIT_NO_SUCH_SERVICE) return { loaded: false, running: false, pid: null };
  // any other failure (a timeout, launchd busy) says nothing about the job (QA 51b7e43)
  if (code !== 0) return { isUnknown: true };
  const pid = /^\s*pid = (\d+)\s*$/m.exec(stdout)?.[1];
  const running = /^\s*state = running\s*$/m.test(stdout);
  const lastExit = /^\tlast exit code = (-?\d+)/m.exec(stdout)?.[1];
  return { loaded: true, running, pid: pid ? Number(pid) : null, lastExitCode: lastExit === undefined ? null : Number(lastExit), job: parseJob(stdout) };
}

/**
 * The one write: `launchctl kickstart -k gui/<uid>/<label>` (stop the running job and start it again, so it reads the
 * new session). Used only by the config UI's "restart the daemon" after a login (ADR-0007 §11), and only for a job
 * that is the instance's own (§17). Resolves with the launchctl exit code; null when launchd is not available.
 */
async function kickstart(label: string, run: LaunchctlRunner = runLaunchctl, platform: string = process.platform, uid: number = process.getuid?.() ?? 0): Promise<{ code: number } | null> {
  if (platform !== "darwin") return null;
  const { code } = await run(["kickstart", "-k", `gui/${uid}/${label}`]);
  return { code };
}

/**
 * `launchctl bootstrap gui/<uid> <plist>`: load a LaunchAgent plist (RunAtLoad starts it). Used only by the daemon's
 * autostart (ADR-0008) for a label the caller has checked is the instance's own. null when launchd is not available.
 */
async function bootstrap(plistPath: string, run: LaunchctlRunner = runLaunchctl, platform: string = process.platform, uid: number = process.getuid?.() ?? 0): Promise<{ code: number } | null> {
  if (platform !== "darwin") return null;
  const { code } = await run(["bootstrap", `gui/${uid}`, plistPath]);
  return { code };
}

/**
 * `launchctl bootout gui/<uid>/<label>`: stop the job (SIGTERM) and unload it. Used only by the daemon's autostart
 * (ADR-0008: reinstall, logout, uninstall) for a label the caller has checked is the instance's own.
 */
async function bootout(label: string, run: LaunchctlRunner = runLaunchctl, platform: string = process.platform, uid: number = process.getuid?.() ?? 0): Promise<{ code: number } | null> {
  if (platform !== "darwin") return null;
  const { code } = await run(["bootout", `gui/${uid}/${label}`]);
  return { code };
}

/** launchd (macOS): job state (read-only), kickstart, and the autostart's bootstrap / bootout (ADR-0008). */
export const LaunchdAdapter = { jobState, kickstart, bootstrap, bootout } as const;
