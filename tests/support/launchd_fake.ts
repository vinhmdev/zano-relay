import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { DaemonLaunchdDeps } from "../../src/bootstrap/daemon_launchd_module.ts";
import { LaunchdAdapter, type LaunchdKnownState } from "../../src/core/process/launchd_adapter.ts";
import { LaunchdPlistService } from "../../src/core/process/launchd_plist_service.ts";

/**
 * A fake launchd: never the machine's real launchctl. bootstrap reads the plist it is given and "runs" it; bootout
 * unloads, and refuses a label that is already loaded; print shows what a loaded job runs (its arguments and PATH), like `launchctl print`.
 */
export function createLaunchdFake(o: { home: string; packageDir: string; nodePath: string }, preloaded: Record<string, LaunchdKnownState> = {}) {
  const jobs = new Map<string, LaunchdKnownState>(Object.entries(preloaded));
  const calls: string[] = [];
  /** a job launchd does not let go: bootout fails and the job stays loaded; or a bootstrap that fails */
  const stuck = { isBootoutStuck: false, isBootstrapStuck: false };
  /** launchd's own time, moved only by the module's sleeps: a job may take `exitMs` to leave, the next `bootstrapErrors` loads answer 5, and the next `printErrors` prints fail */
  const timing = { now: 0, exitMs: 0, bootstrapErrors: 0, printErrors: 0 };
  const leavesAt = new Map<string, number>();
  let nextPid = 5000;
  const deps: DaemonLaunchdDeps = {
    home: o.home, userHome: o.home, packageDir: o.packageDir, nodePath: o.nodePath,
    // a long sleep is the watch over a job still stopping: it must not keep the test process alive
    sleep: async (ms) => {
      timing.now += ms;
      if (ms >= 5_000) await delay(1, undefined, { ref: false });
    },
    jobState: async (label) => {
      calls.push(`print ${label}`);
      // what the real adapter makes of a print that fails
      if (timing.printErrors > 0) {
        timing.printErrors--;
        return LaunchdAdapter.jobState(label, async () => ({ code: 5, stdout: "" }), "darwin", 501);
      }
      if ((leavesAt.get(label) ?? Infinity) <= timing.now) {
        jobs.delete(label);
        leavesAt.delete(label);
      }
      return jobs.get(label) ?? { loaded: false, running: false, pid: null };
    },
    bootstrap: async (file) => {
      calls.push(`bootstrap ${file}`);
      if (stuck.isBootstrapStuck || timing.bootstrapErrors-- > 0) return { code: 5 };
      const xml = fs.readFileSync(file, "utf8");
      const label = /<key>Label<\/key>\s*<string>([^<]+)<\/string>/.exec(xml)?.[1] ?? "";
      if (jobs.has(label)) return { code: 37 };
      const pid = nextPid++;
      jobs.set(label, {
        loaded: true, running: true, pid, lastExitCode: null,
        job: { plistPath: file, arguments: LaunchdPlistService.programArgumentsOf(xml), environment: { PATH: "/usr/bin" }, workingDirectory: null },
      });
      return { code: 0 };
    },
    bootout: async (label) => {
      calls.push(`bootout ${label}`);
      if (stuck.isBootoutStuck) return { code: 5 };
      if (timing.exitMs > 0) leavesAt.set(label, timing.now + timing.exitMs);
      else jobs.delete(label);
      return { code: 0 };
    },
    env: {},
  };
  const writes = (): string[] => calls.filter((c) => !c.startsWith("print "));
  return { deps, jobs, calls, writes, stuck, timing };
}
