import fs from "node:fs";
import type { DaemonLaunchdDeps } from "../../src/bootstrap/daemon_launchd_module.ts";
import type { LaunchdJobState } from "../../src/core/process/launchd_adapter.ts";
import { LaunchdPlistService } from "../../src/core/process/launchd_plist_service.ts";

/**
 * A fake launchd: never the machine's real launchctl. bootstrap reads the plist it is given and "runs" it; bootout
 * unloads; print shows what a loaded job runs (its arguments and PATH), like `launchctl print`.
 */
export function createLaunchdFake(o: { home: string; packageDir: string; nodePath: string }, preloaded: Record<string, LaunchdJobState> = {}) {
  const jobs = new Map<string, LaunchdJobState>(Object.entries(preloaded));
  const calls: string[] = [];
  /** a job launchd does not let go: bootout fails and the job stays loaded; or a bootstrap that fails */
  const stuck = { isBootoutStuck: false, isBootstrapStuck: false };
  let nextPid = 5000;
  const deps: DaemonLaunchdDeps = {
    home: o.home, userHome: o.home, packageDir: o.packageDir, nodePath: o.nodePath, sleep: async () => {},
    jobState: async (label) => {
      calls.push(`print ${label}`);
      return jobs.get(label) ?? { loaded: false, running: false, pid: null };
    },
    bootstrap: async (file) => {
      calls.push(`bootstrap ${file}`);
      if (stuck.isBootstrapStuck) return { code: 5 };
      const xml = fs.readFileSync(file, "utf8");
      const label = /<key>Label<\/key>\s*<string>([^<]+)<\/string>/.exec(xml)?.[1] ?? "";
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
      jobs.delete(label);
      return { code: 0 };
    },
    env: {},
  };
  const writes = (): string[] => calls.filter((c) => !c.startsWith("print "));
  return { deps, jobs, calls, writes, stuck };
}
