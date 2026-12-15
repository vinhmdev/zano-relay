import type { LaunchdKnownState } from "../../src/core/process/launchd_adapter.ts";

/** A home that is never a test's HOME: what launchd gives the owner's real jobs (the password database's home). */
export const OWNER_HOME = "/Users/owner-of-the-live-daemon";

/**
 * What a fake `launchctl print` reports for a loaded job, as the adapter parses it: the plist template's arguments
 * (`node <repo>/dist/cli.js [--instance <n>] daemon --launchd`) and the job's environment. Never the real launchctl.
 * `home` set = the plist sets HOME (the job reads that home's config); unset = launchd's own home for the user.
 */
export function launchdJob(o: { running?: boolean; pid?: number | null; instance?: string; home?: string; dataDir?: string } = {}): LaunchdKnownState {
  const running = o.running ?? true;
  return {
    loaded: true, running, pid: running ? (o.pid ?? 4242) : null,
    job: {
      plistPath: `${o.home ?? OWNER_HOME}/Library/LaunchAgents/local.zano-relay.${o.instance ?? "daemon"}.plist`,
      arguments: ["/usr/local/bin/node", "/opt/zano-relay/dist/cli.js", ...(o.instance ? ["--instance", o.instance] : []), "daemon", "--launchd"],
      environment: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        ...(o.home ? { HOME: o.home } : {}),
        ...(o.dataDir ? { ZANO_RELAY_DATA_DIR: o.dataDir } : {}),
      },
      workingDirectory: "/opt/zano-relay",
    },
  };
}
