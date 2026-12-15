/**
 * The background listener's autostart (ADR-0008, owner decision 2026-12-10): once a QR login on the config page
 * succeeds, the instance's daemon is installed as a macOS LaunchAgent (its own label, `local.zano-relay.daemon` /
 * `local.zano-relay.<name>`) and started, independent of the `web` process: RunAtLoad starts it at every macOS login,
 * KeepAlive restarts it after a crash or a kill, and only Đăng xuất (page or CLI `logout`) or the developer's
 * `uninstall` stop and remove it.
 *
 * launchd never runs the package where `web` found it (an npx cache `npm cache clean` empties, or a checkout under
 * ~/Desktop, which a LaunchAgent cannot read without a TCC grant: it hangs in open()). It runs a copy under
 * `~/Library/Application Support/zano-relay/runtime/<version>-<hash>` with the absolute node `web` runs on
 * (process.execPath). `web` refreshes that copy, and reloads every job this autostart installed, when the build changes.
 *
 * Every write goes only to a label whose loaded job is this instance's own (ADR-0007 §17): a job with the label that
 * runs another config or data dir, or whose arguments cannot be read, is never booted out or replaced.
 * Composition root like `ui_module.ts`: it composes launchd, the package copy, the session, the lease and messages.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Command } from "commander";
import { MigrationAdapter } from "../core/database/migration_adapter.ts";
import { PackageCopyAdapter, type PackageCopy } from "../core/filesystem/package_copy_adapter.ts";
import { PrivateFileAdapter } from "../core/filesystem/private_file_adapter.ts";
import type { Logger } from "../core/logging/logger_adapter.ts";
import { SecretRedactionService } from "../core/logging/secret_redaction_service.ts";
import { LaunchdAdapter, type LaunchdJobSpec, type LaunchdJobState, type LaunchdKnownState } from "../core/process/launchd_adapter.ts";
import { LaunchdPlistService } from "../core/process/launchd_plist_service.ts";
import type { CliDeps } from "../shared/cli/cli_context_adapter.ts";
import type { ResolvedConfig } from "../shared/config/app_config.ts";
import { InstanceRegistryAdapter } from "../shared/config/instance_registry_adapter.ts";
import { LaunchdJobConfig, type OwnLaunchdState } from "../shared/config/launchd_job_config.ts";
import { MACHINE_NAME, NPX_COMMAND, PAGE_COMMAND } from "../shared/config/product_name_config.ts";
import { UiHttpError, UiResponseService } from "../shared/ui/ui_response_service.ts";
import type { UiInstanceContext, UiRoute } from "../shared/ui/ui_route_model.ts";
import { CheckSessionUseCase, TrackLoginStreakUseCase, type DaemonStopResult } from "../domains/identity/session/index.ts";
import { MessageRepository } from "../domains/messaging/messages/index.ts";
import { ListenerLeaseRepository } from "../domains/sync/listener_leases/index.ts";
import { InstanceModule } from "./instance_module.ts";
import { ListenerBuildModule } from "./listener_build_module.ts";

const { json } = UiResponseService;

/**
 * How long to wait for a job to leave launchd after `bootout`. The daemon's own stop has no upper limit (it lets a
 * running sync end, then gives the webhook 5 s), so launchd sets it: it kills the job at its exit timeout. Our plists
 * do not set ExitTimeOut and the default is "system-defined" (launchd.plist(5)): `launchctl print` shows 5 s on
 * macOS 27, and 20 s was the documented default before. 30 s = the longer one and a margin for the teardown.
 */
const BOOTOUT_WAIT_MS = 30_000;
const BOOTOUT_POLL_MS = 250;
/**
 * An install, an upgrade and a logout read the job's state again when `launchctl print` fails: 3 more times, 0.5 s apart
 * (1.5 s in all), and no new read once 5 s have passed, since a print that hangs takes up to 15 s by itself.
 */
const STATE_RETRIES = 3;
const STATE_RETRY_MS = 500;
const STATE_READ_LIMIT_MS = 5_000;
/** How often a job that outlived that wait is looked at, to load it again once it has gone. */
const COMEBACK_POLL_MS = 5_000;
/**
 * How long that watch lasts while the old job stays loaded. launchd kills a job within seconds, so one still there was
 * never let go, and a `bootout` by hand much later is the owner's own choice, not ours to undo.
 */
const COMEBACK_WAIT_MS = 10 * 60_000;
/** Loads refused in a row before the page stops trying to bring a listener back (about a minute). */
const COMEBACK_TRIES = 10;
const STILL_TRYING = "trang còn thử lại trong khoảng một phút, hãy để trang mở.";
const CANNOT_RUN = "Nghe tin nền chưa chạy được: không còn Node hoặc bản Zano-relay mà nó chạy.";

export interface DaemonLaunchdDeps {
  /** the user's home: ~/Library/LaunchAgents and the runtime copies live under it */
  home: string;
  /** the home launchd gives the user's jobs (ownership check, ADR-0007 §17); default: the password database's */
  userHome?: string;
  /** the running package's folder (the one with package.json): what gets copied */
  packageDir: string;
  /** the node binary the job runs (process.execPath of `web`) */
  nodePath: string;
  jobState(label: string): Promise<LaunchdJobState | null>;
  bootstrap(plistFile: string): Promise<{ code: number } | null>;
  bootout(label: string): Promise<{ code: number } | null>;
  sleep?: (ms: number) => Promise<void>;
  /** test seam: the label to use instead of the instance's (the launchd smoke uses a `.test.` label) */
  labelOf?: (config: ResolvedConfig) => string;
  /** the environment (`ZANO_RELAY_DEV_REFRESH`); default process.env */
  env?: Readonly<Record<string, string | undefined>>;
  /** ends the watch over a listener that is still stopping (the page is closing) */
  signal?: AbortSignal;
  log?: Logger;
}

/** Why an install or a removal was refused; `code` is the API's error code. */
class DaemonLaunchdError extends Error {
  override name = "DaemonLaunchdError";
  readonly code: "daemon_unknown" | "daemon_not_installed" | "session_refused" | "refused";

  constructor(code: DaemonLaunchdError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/** What the listener card shows (contract DaemonListenerStatus.state). */
type ListenerCardState =
  | "listening" | "starting" | "waiting" | "stopped" | "not_installed" | "needs_login" | "label_used_elsewhere" | "unknown" | "unsupported";

/** The running package: dist/bootstrap/<this>.js (or src/bootstrap/<this>.ts in tests) → the folder with package.json. */
const defaultPackageDir = (): string => path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Real launchd, the running package and node; the CLI's seams win when a test sets them. */
function defaultDeps(cli: Pick<CliDeps, "launchdJobState" | "launchdBootstrap" | "launchdBootout" | "sleep"> = {}): DaemonLaunchdDeps {
  return {
    home: os.homedir(), packageDir: defaultPackageDir(), nodePath: process.execPath, env: process.env,
    ...(cli.sleep ? { sleep: cli.sleep } : {}),
    jobState: cli.launchdJobState ?? ((label) => LaunchdAdapter.jobState(label)),
    bootstrap: cli.launchdBootstrap ?? ((file) => LaunchdAdapter.bootstrap(file)),
    bootout: cli.launchdBootout ?? ((label) => LaunchdAdapter.bootout(label)),
  };
}

const labelFor = (config: ResolvedConfig, d: DaemonLaunchdDeps): string => d.labelOf?.(config) ?? config.instance.launchdLabel;
const filesOf = (config: ResolvedConfig) => ({ configFile: config.source.path, dataDir: config.paths.dataDir });
const logFileOf = (config: ResolvedConfig): string => path.join(config.instance.logDir, "daemon.log");
const isInside = (child: string, parent: string): boolean => {
  const rel = path.relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/** The job of the instance's label: `raw` as launchd answered, `job` the same when it could be read, `own` whose it is. */
interface LabelJob {
  label: string;
  raw: LaunchdJobState | null;
  job: LaunchdKnownState | null;
  own: OwnLaunchdState;
}

const labelJob = (config: ResolvedConfig, d: DaemonLaunchdDeps, raw: LaunchdJobState | null): LabelJob =>
  ({ label: labelFor(config, d), raw, job: raw === null || raw.isUnknown ? null : raw, own: LaunchdJobConfig.ownState(raw, filesOf(config), d.userHome) });

/** One look, to show it. */
const ownJob = async (config: ResolvedConfig, d: DaemonLaunchdDeps): Promise<LabelJob> => labelJob(config, d, await d.jobState(labelFor(config, d)));
/** To act on it: a failed print is tried again before it counts as unknown. */
const ownJobToActOn = async (config: ResolvedConfig, d: DaemonLaunchdDeps): Promise<LabelJob> => labelJob(config, d, await readState(labelFor(config, d), d));

/** The label's state, read again a few times while `launchctl print` fails. */
async function readState(label: string, d: DaemonLaunchdDeps): Promise<LaunchdJobState | null> {
  const startedAt = Date.now();
  let state = await d.jobState(label);
  for (let i = 0; i < STATE_RETRIES && state?.isUnknown && Date.now() - startedAt < STATE_READ_LIMIT_MS; i++) {
    await sleepFor(d, STATE_RETRY_MS);
    state = await d.jobState(label);
  }
  return state;
}

/** Refuse a label that is not this instance's own (another config, or unreadable): it is never touched. */
function assertOwnLabel(label: string, own: OwnLaunchdState): void {
  const check = `launchctl print gui/$(id -u)/${label}`;
  if (own.isJobUnreadable) {
    throw new DaemonLaunchdError("daemon_unknown", `Không đọc được tiến trình nền ${label} đang chạy config nào, nên không đụng tới nó. Xem: ${check}`);
  }
  if (own.isLabelUsedElsewhere) {
    throw new DaemonLaunchdError("daemon_not_installed", `Nhãn launchd ${label} đang chạy một bản cài khác (config hoặc thư mục dữ liệu khác, `
      + `vd. HOME khác), nên không thay nó. Xem: ${check}`);
  }
}

/**
 * The job's arguments: `<node> <copy>/dist/cli.js --instance <n> daemon --launchd`, plus `--config` and `--data-dir`
 * only when the job would otherwise read another config or data dir (a `web --config` / `--data-dir` run): checked
 * with the same rule that decides whose a job is, so the installed job is always this instance's own.
 */
function jobArguments(config: ResolvedConfig, d: DaemonLaunchdDeps, cliPath: string, spec: Omit<LaunchdJobSpec, "arguments">): string[] {
  const name = config.instance.name;
  const candidates = [
    ["--instance", name],
    ["--instance", name, "--config", config.source.path],
    ["--instance", name, "--config", config.source.path, "--data-dir", config.paths.dataDir],
  ];
  for (const flags of candidates) {
    const args = [d.nodePath, cliPath, ...flags, "daemon", "--launchd"];
    if (LaunchdJobConfig.isJobFor({ ...spec, arguments: args }, filesOf(config), d.userHome)) return args;
  }
  throw new DaemonLaunchdError("refused", `Không dựng được lệnh chạy nền đọc đúng config ${config.source.path} và thư mục dữ liệu ${config.paths.dataDir}.`);
}

/** Anything launchd must read that sits where a LaunchAgent hangs (TCC): refuse before installing. */
function assertReadableByLaunchd(config: ResolvedConfig, d: DaemonLaunchdDeps): void {
  const places: Array<[string, string]> = [
    ["node", d.nodePath], ["file cấu hình", config.source.path], ["thư mục dữ liệu", config.paths.dataDir], ["thư mục media", config.paths.mediaDir],
  ];
  for (const [what, p] of places) {
    const folder = LaunchdJobConfig.tccFolderOf(p, d.home);
    if (folder) {
      throw new DaemonLaunchdError("refused", `${what} (${p}) nằm trong ${folder}: macOS không cho tiến trình nền đọc ở đó (nó treo khi mở file). `
        + `Chuyển ${what} ra chỗ khác (vd. ~/.local/share), rồi bấm Bật lại.`);
    }
  }
}

/** The ProgramArguments of a plist file, or null when it cannot be read or has none. */
function plistArguments(file: string): string[] | null {
  try {
    return LaunchdPlistService.programArgumentsOf(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** The runtime copy ids every zano-relay plist in ~/Library/LaunchAgents runs (so prune keeps them), except `exceptPlist`. */
function copiesInUse(d: DaemonLaunchdDeps, exceptPlist?: string): Set<string> {
  const dir = path.dirname(LaunchdJobConfig.plistFile("x", d.home));
  const root = LaunchdJobConfig.runtimeRoot(d.home);
  const ids = new Set<string>();
  const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  for (const name of names) {
    if (!name.startsWith(`local.${MACHINE_NAME}.`) || !name.endsWith(".plist") || path.join(dir, name) === exceptPlist) continue;
    for (const a of plistArguments(path.join(dir, name)) ?? []) if (isInside(a, root)) ids.add(copyIdOf(a, root));
  }
  return ids;
}

/** The runtime copy a path inside the runtime root belongs to (its first folder). */
const copyIdOf = (file: string, root: string): string => path.relative(root, file).split(path.sep)[0] ?? "";

/** Drop the runtime copies no plist runs (and not `keepId`), under the runtime lock (review finding 2). */
function pruneUnused(d: DaemonLaunchdDeps, keepId?: string): Promise<string[]> {
  const root = LaunchdJobConfig.runtimeRoot(d.home);
  return PackageCopyAdapter.withRuntimeLock(root, () => {
    const keep = copiesInUse(d);
    if (keepId !== undefined) keep.add(keepId);
    return PackageCopyAdapter.pruneCopies(root, keep);
  });
}

/** `web` runs from a git checkout (a `.git` beside package.json): a developer's build, not a release (review finding 3). */
const isCheckout = (packageDir: string): boolean => fs.existsSync(path.join(packageDir, ".git"));

/** The arguments of the plist this autostart wrote for a label, or null (no plist, or one that runs no runtime copy). */
function autostartArguments(label: string, d: DaemonLaunchdDeps): string[] | null {
  const args = plistArguments(LaunchdJobConfig.plistFile(label, d.home));
  const cli = args?.[1];
  return cli && isInside(cli, LaunchdJobConfig.runtimeRoot(d.home)) ? args : null;
}

/** The label's plist when it runs this instance, or null (none, unreadable, or another HOME's with the same name). */
function ownPlist(config: ResolvedConfig, d: DaemonLaunchdDeps, label: string): string | null {
  const file = LaunchdJobConfig.plistFile(label, d.home);
  const spec: LaunchdJobSpec = { plistPath: file, arguments: plistArguments(file), environment: {}, workingDirectory: null };
  return LaunchdJobConfig.isJobFor(spec, filesOf(config), d.userHome) ? file : null;
}

/** A job we asked to stop and that did not go: `isUnknown` = launchd could not say whether it still runs. */
interface NotStopped {
  code: number | null;
  isUnknown: boolean;
}

/** launchd says it has no such job; an unknown state is not that. */
const isGone = (state: LaunchdJobState | null): boolean => state === null || (!state.isUnknown && !state.loaded);

const sleepFor = (d: DaemonLaunchdDeps, ms: number): Promise<unknown> => (d.sleep ? d.sleep(ms) : delay(ms));

/**
 * Boot the label out and wait until launchd no longer has it (bootout returns before the job has exited). Returns
 * null once it is gone, else the bootout exit code (review finding 1) and whether the job is still loaded after the wait
 * or its state could not be read.
 */
async function bootoutAndWait(label: string, d: DaemonLaunchdDeps): Promise<NotStopped | null> {
  const result = await d.bootout(label);
  // by the clock too: a print that hangs takes up to 15 s, and the listener may already be off
  const startedAt = Date.now();
  for (let waited = 0; waited < BOOTOUT_WAIT_MS && Date.now() - startedAt < BOOTOUT_WAIT_MS; waited += BOOTOUT_POLL_MS) {
    if (isGone(await d.jobState(label))) return null;
    await sleepFor(d, BOOTOUT_POLL_MS);
  }
  // read once more after the last wait: only a job launchd no longer has counts as stopped
  const last = await readState(label, d);
  return isGone(last) ? null : { code: result?.code ?? null, isUnknown: last?.isUnknown === true };
}

/** Load a plist. launchd may still be tearing the old job down (bootstrap: 5 Input/output error): one more try after 1 s. */
async function bootstrapWithRetry(plistFile: string, d: DaemonLaunchdDeps): Promise<{ code: number } | null> {
  const loaded = await d.bootstrap(plistFile);
  if (!loaded || loaded.code === 0) return loaded;
  await sleepFor(d, 1_000);
  return d.bootstrap(plistFile);
}

const launchdPrint = (label: string): string => `launchctl print gui/$(id -u)/${label}`;

/** The job launchd would not let go of, in one line (Vietnamese, for the owner). */
const stillRunningText = (label: string, stuck: NotStopped): string => stuck.isUnknown
  ? `Đã yêu cầu nghe tin nền (${label}) dừng, nhưng sau đó không đọc được trạng thái của nó: nó có thể đã dừng hoặc vẫn chạy. Thử lại sau ít phút; xem: ${launchdPrint(label)}.`
  : `Tiến trình nghe tin nền (${label}) vẫn chạy sau khi đã yêu cầu launchd dừng nó (launchctl bootout: mã ${stuck.code ?? "?"}). `
  + `Thử lại sau ít phút; xem: ${launchdPrint(label)}`;

/** The same when the job was stopped to be replaced: `nothingDone` ("Chưa nâng cấp gì."), and who starts it again (the page, when there is a plist to load). */
const stillStoppingText = (label: string, stuck: NotStopped, nothingDone: string, plistFile: string): string =>
  `Đã yêu cầu nghe tin nền dừng, nhưng sau hơn ${BOOTOUT_WAIT_MS / 1000} giây ${stuck.isUnknown ? "vẫn không đọc được trạng thái của nó" : "nó vẫn chạy"}. ${nothingDone} `
  + (stuck.isUnknown ? "Nó có thể đã dừng hoặc dừng bất cứ lúc nào. " : "Nó có thể dừng bất cứ lúc nào. ")
  + (fs.existsSync(plistFile)
    ? `Nếu nó dừng trong ${COMEBACK_WAIT_MS / 60_000} phút tới, trang tự chạy lại nó như cũ, nên hãy để trang mở và thử lại sau ít phút. `
    : `Trang không tự chạy lại được vì không còn file cài đặt (${plistFile}), nên hãy thử lại sau ít phút. `)
  + `(${label}, launchctl bootout: mã ${stuck.code ?? "?"}; xem: ${launchdPrint(label)})`;

/** Node and cli.js of a plist are both there: launchd can run what it names. */
function isRunnable(plistFile: string): boolean {
  const args = plistArguments(plistFile);
  return args !== null && args.length >= 2 && args.slice(0, 2).every((file) => fs.existsSync(file));
}

/** The text of a plist, null when there is none or it cannot be read (then there is nothing to put back). */
function plistText(plistFile: string): string | null {
  try {
    return fs.readFileSync(plistFile, "utf8");
  } catch {
    return null;
  }
}

/** A reason inside a longer message: it ends with exactly one full stop. */
const asSentence = (why: string): string => `${why.trimEnd().replace(/\.+$/, "")}.`;

/** One install or removal per label at a time in this process (a double click on Bật lại, a login during a refresh). */
const busyLabels = new Map<string, Promise<unknown>>();
function oneAtATime<T>(label: string, work: () => Promise<T>): Promise<T> {
  const before = busyLabels.get(label) ?? Promise.resolve();
  const next = before.catch(() => undefined).then(work);
  busyLabels.set(label, next);
  void next.catch(() => undefined).finally(() => {
    if (busyLabels.get(label) === next) busyLabels.delete(label);
  });
  return next;
}

/** The watches over listeners we asked to stop and still have to load again, by label; a new owner of the label ends its watch. */
const comebacks = new Map<string, symbol>();

/**
 * The label should run `plistFile` and does not: load it, as soon as launchd takes it. `stopping` is the job we asked to
 * stop and that is still loaded, waited for first; null when nothing is loaded, so any job seen later is somebody else's.
 * Runs beside the answer to the owner and holds neither the label nor the process. Ends when a job is back (loaded by us
 * or anybody else), the plist is gone, another install or removal took the label over, the old job is still loaded or
 * the state still cannot be read after COMEBACK_WAIT_MS, launchd refused COMEBACK_TRIES times, or the page closes.
 */
function keepLoading(label: string, plistFile: string, stopping: LaunchdKnownState | null, d: DaemonLaunchdDeps): void {
  const watch = Symbol(label);
  comebacks.set(label, watch);
  let failures = 0;
  let waited = 0;
  const startedAt = Date.now();
  const look = async (): Promise<boolean> => {
    if (comebacks.get(label) !== watch || d.signal?.aborted || !fs.existsSync(plistFile)) return true;
    const now = await d.jobState(label);
    if (now !== null && !isGone(now)) {
      // a job where none was left, or another pid: launchd or somebody else started it again; an unknown state: look again
      if (!now.isUnknown && (stopping === null || (now.pid !== null && now.pid !== (stopping.pid ?? now.pid)))) return true;
      waited += COMEBACK_POLL_MS;
      if (waited < COMEBACK_WAIT_MS && Date.now() - startedAt < COMEBACK_WAIT_MS) return false;
      if (now.isUnknown) d.log?.warn(`Sau ${COMEBACK_WAIT_MS / 60_000} phút vẫn không đọc được trạng thái nghe tin nền ${label} (launchctl print lỗi); trang không thử chạy lại nữa. Nếu nghe tin nền đang dừng, bấm Bật lại.`);
      else d.log?.warn(`Nghe tin nền ${label} vẫn chạy ${COMEBACK_WAIT_MS / 60_000} phút sau khi được yêu cầu dừng; trang không theo dõi nữa. Nếu sau này nó dừng, bấm Bật lại.`);
      return true;
    }
    const loaded = await bootstrapWithRetry(plistFile, d);
    if (loaded?.code === 0) {
      if (isRunnable(plistFile)) d.log?.info(`Nghe tin nền ${label} đã được chạy lại.`);
      else d.log?.warn(`Nghe tin nền ${label}: ${CANNOT_RUN}`);
      return true;
    }
    if (++failures < COMEBACK_TRIES) return false;
    d.log?.warn(`Không chạy lại được nghe tin nền ${label} (launchctl bootstrap: mã ${loaded?.code ?? "?"}).`);
    return true;
  };
  const run = async (): Promise<void> => {
    let isDone = false;
    while (!isDone) {
      await (d.sleep ? d.sleep(COMEBACK_POLL_MS) : delay(COMEBACK_POLL_MS, undefined, { ref: false }));
      isDone = await oneAtATime(label, look);
    }
  };
  void run()
    .catch((err: unknown) => d.log?.warn(`Không theo dõi tiếp được nghe tin nền ${label}: ${SecretRedactionService.redactText((err as Error).message)}`))
    .finally(() => {
      if (comebacks.get(label) === watch) comebacks.delete(label);
    });
}

/**
 * A step after the stop failed, so the listener is ours to start again: load `plistFile` and say what is true now.
 * launchd also takes a plist whose program is gone, so only one that can run counts as running again.
 * `say`: the words for "it runs again", and the button that repeats the step.
 */
async function loadAgain(label: string, plistFile: string, say: { done: string; button: string }, d: DaemonLaunchdDeps): Promise<string> {
  if (!fs.existsSync(plistFile)) {
    comebacks.delete(label);
    return `Nghe tin nền đang dừng và không còn file cài đặt để chạy lại (${plistFile}). Xử lý lý do trên rồi bấm ${say.button}.`;
  }
  const loaded = await bootstrapWithRetry(plistFile, d);
  if (loaded?.code === 0) {
    comebacks.delete(label);
    return isRunnable(plistFile) ? say.done : `${CANNOT_RUN} Xử lý lý do trên rồi bấm ${say.button}.`;
  }
  keepLoading(label, plistFile, null, d);
  return `Nghe tin nền đang dừng và chưa chạy lại được (mã ${loaded?.code ?? "?"}); ${STILL_TRYING}`;
}

export interface DaemonInstallResult {
  label: string;
  plistFile: string;
  copy: PackageCopy;
  isReplaced: boolean;
}

/**
 * Install (or reinstall) the instance's daemon as a LaunchAgent and start it: refresh the runtime copy, write the plist
 * (0600) to ~/Library/LaunchAgents, boot out the instance's own loaded job if any, bootstrap the new one (RunAtLoad
 * starts it), then drop runtime copies no plist runs any more. Throws DaemonLaunchdError when the label is not this
 * instance's own, a file sits where launchd cannot read it, or launchctl fails. When a step after the stop fails, the
 * listener is loaded again (ADR-0007, "Upgrade on request": once stopped, starting it again is our duty).
 * Refused when a logout deleted the session after this was asked for.
 */
function install(config: ResolvedConfig, d: DaemonLaunchdDeps): Promise<DaemonInstallResult> {
  const hadSession = fs.existsSync(config.paths.sessionFile);
  return oneAtATime(labelFor(config, d), () => installHeld(config, d, { hadSession, stopped: null }));
}

/**
 * The install, for a caller that holds the label. `stopped`: withListenerStopped left nothing loaded under the label, so
 * a state that cannot be read now does not hold the install back. launchd refuses a second job with the label, so this
 * never replaces one another process loaded meanwhile; its plist (no longer `stopped.plist`) is not overwritten either.
 */
async function installHeld(
  config: ResolvedConfig, d: DaemonLaunchdDeps, before: { hadSession: boolean; stopped: { plist: string | null } | null },
): Promise<DaemonInstallResult> {
  const label = labelFor(config, d);
  const { stopped } = before;
  const seen = await ownJobToActOn(config, d);
  const isUnknown = seen.raw?.isUnknown === true;
  const { raw, job, own } = stopped !== null && isUnknown ? labelJob(config, d, { loaded: false, running: false, pid: null }) : seen;
  if (raw === null) throw new DaemonLaunchdError("refused", `Nghe tin nền tự động chỉ có trên macOS (launchd). Chạy tay: ${NPX_COMMAND} daemon.`);
  assertOwnLabel(label, own);
  assertReadableByLaunchd(config, d);
  const root = LaunchdJobConfig.runtimeRoot(d.home);
  const plistFile = LaunchdJobConfig.plistFile(label, d.home);
  const logFile = logFileOf(config);
  const environment = { PATH: `${path.dirname(d.nodePath)}:/usr/bin:/bin:/usr/sbin:/sbin` };
  /** What another process did since this was asked for that the install must not undo; null = nothing. */
  const overtaken = (): DaemonLaunchdError | null => {
    if (before.hadSession && !fs.existsSync(config.paths.sessionFile)) {
      return new DaemonLaunchdError("session_refused", "Tài khoản đã đăng xuất trong lúc đó, nên không cài lại nghe tin nền. Đăng nhập lại bằng mã QR thì nghe tin nền tự bật.");
    }
    if (stopped === null || plistText(plistFile) === stopped.plist) return null;
    return new DaemonLaunchdError("refused", `Tiến trình khác đã đổi file cài đặt nghe tin nền (${plistFile}) sau khi trang dừng nó, nên trang không ghi đè. `
      + `${isUnknown ? "Không đọc được trạng thái nghe tin nền từ launchd. " : ""}Xem: ${launchdPrint(label)}`);
  };
  /** Under the runtime lock: the copy, then (when `isWritten`) the plist that runs it, so no prune falls between. */
  const prepare = (isWritten: boolean): Promise<PackageCopy> => PackageCopyAdapter.withRuntimeLock(root, () => {
    const copy = PackageCopyAdapter.ensureCopy(d.packageDir, root);
    const cliPath = path.join(copy.packageDir, "dist", "cli.js");
    if (!fs.existsSync(cliPath)) throw new DaemonLaunchdError("refused", `Bản chép không có ${cliPath}: chạy npm run build rồi thử lại.`);
    const refusal = overtaken();
    if (refusal) throw refusal;
    const programArguments = jobArguments(config, d, cliPath, { plistPath: null, environment, workingDirectory: copy.packageDir });
    if (isWritten) {
      // the log exists before launchd opens it, owner-only (as make daemon-install does)
      PrivateFileAdapter.ensurePrivateDir(path.dirname(logFile));
      if (!fs.existsSync(logFile)) PrivateFileAdapter.writePrivateFile(logFile, "");
      PrivateFileAdapter.tightenFile(logFile);
      PrivateFileAdapter.writePrivateFile(plistFile, LaunchdPlistService.render({ label, programArguments, workingDirectory: copy.packageDir, environment, logFile }));
    }
    return copy;
  });
  const isReplaced = own.state?.loaded === true;
  /** The old job is stopped and the new one could not be prepared: load what ran before, and say what is true now. */
  const recover = async (err: unknown, oldPlistFile: string, oldPlist: string | null): Promise<DaemonLaunchdError> => {
    const why = SecretRedactionService.redactText((err as Error).message);
    try {
      // the plist may already name the new copy: that one is fine too when it can run, else the old text goes back
      if (!isRunnable(oldPlistFile) && oldPlist !== null) PrivateFileAdapter.writePrivateFile(oldPlistFile, oldPlist);
    } catch (restoreErr) {
      d.log?.warn(`Không ghi lại được ${oldPlistFile}: ${SecretRedactionService.redactText((restoreErr as Error).message)}`);
    }
    // the old job ran from another path that cannot run any more: this instance's own plist in its usual place still may
    const again = !isRunnable(oldPlistFile) && ownPlist(config, d, label) !== null && isRunnable(plistFile) ? plistFile : oldPlistFile;
    return new DaemonLaunchdError("refused", `Chưa cài lại: ${asSentence(why)} ${await loadAgain(label, again, { done: "Nghe tin nền đã chạy lại.", button: "Bật lại" }, d)}`);
  };
  let copy: PackageCopy;
  if (isReplaced) {
    // the copy first (the old job keeps listening meanwhile), then stop the old job, then point the plist at the copy;
    // a job launchd will not let go keeps its plist and copy, and nothing is loaded over it (review finding 1)
    await prepare(false);
    // read while the old job still runs: nothing about this file may fail once the listener is off
    const oldPlistFile = job?.job?.plistPath ?? plistFile;
    const oldPlist = plistText(oldPlistFile);
    const stuck = await bootoutAndWait(label, d);
    if (stuck) {
      keepLoading(label, oldPlistFile, job, d);
      throw new DaemonLaunchdError("refused", stillStoppingText(label, stuck, "Chưa cài lại.", oldPlistFile));
    }
    try {
      copy = await prepare(true);
    } catch (err) {
      throw overtaken() ?? await recover(err, oldPlistFile, oldPlist);
    }
  } else {
    copy = await prepare(true);
  }
  // from here the label runs the new plist: nobody brings the old job back
  comebacks.delete(label);
  const loaded = await bootstrapWithRetry(plistFile, d);
  if (!loaded || loaded.code !== 0) {
    // also when nothing was loaded before: this call ended the watch of an earlier press, or follows a Nâng cấp
    keepLoading(label, plistFile, null, d);
    throw new DaemonLaunchdError("refused", `launchctl bootstrap ${plistFile} không thành công (mã ${loaded?.code ?? "?"}). Xem log: ${logFile}. ${isUnknown ? "Không đọc được trạng thái nghe tin nền; nếu nó đang dừng thì" : "Nghe tin nền đang dừng;"} ${STILL_TRYING}`);
  }
  await pruneUnused(d, copy.id);
  return { label, plistFile, copy, isReplaced };
}

/**
 * Stop and remove the instance's LaunchAgent (logout, uninstall): bootout when the loaded job is this instance's own,
 * then delete its plist when that plist is this instance's. A label used by another config is left alone (isRemoved
 * false, the message says why). One that cannot be read may be this instance's: nothing is stopped or deleted, and
 * isStillRunning keeps the session. Unused runtime copies are dropped.
 */
function remove(config: ResolvedConfig, d: DaemonLaunchdDeps): Promise<DaemonStopResult> {
  const label = labelFor(config, d);
  return oneAtATime(label, async () => {
    const { raw, own } = await ownJobToActOn(config, d);
    if (raw === null) return { isRemoved: false, isStillRunning: false, isStopRequested: false, message: "Không có launchd (không phải macOS): không có tiến trình nền nào để gỡ." };
    if (own.isJobUnreadable) {
      return {
        isRemoved: false, isStillRunning: true, isStopRequested: false,
        message: raw.isUnknown
          ? `Không đọc được trạng thái nghe tin nền (${label}) từ launchd, nên chưa dừng gì. Thử lại sau ít phút; xem: ${launchdPrint(label)}.`
          : `Không đọc được tiến trình nền ${label} đang chạy config nào, nên chưa dừng gì. Xem: ${launchdPrint(label)}. Nếu nó là của tài khoản này, dừng nó bằng launchctl bootout gui/$(id -u)/${label} rồi thử lại.`,
      };
    }
    // from here the listener goes: no watch loads it again
    comebacks.delete(label);
    try {
      assertOwnLabel(label, own);
    } catch (err) {
      // not this instance's job: it never used this instance's session, so it does not hold logout back
      return { isRemoved: false, isStillRunning: false, isStopRequested: false, message: `${(err as Error).message} Tiến trình đó vẫn chạy.` };
    }
    let isRemoved = false;
    if (own.state?.loaded) {
      const stuck = await bootoutAndWait(label, d);
      // still loaded, or it cannot be told: the plist and its copy stay, and the caller (logout) must keep the session (review finding 1)
      if (stuck) return { isRemoved: false, isStillRunning: true, isStopRequested: true, message: stillRunningText(label, stuck) };
      isRemoved = true;
    }
    // only a plist that runs this instance (another HOME's plist with the same name is not ours to delete)
    const plistFile = ownPlist(config, d, label);
    if (plistFile !== null) {
      fs.rmSync(plistFile, { force: true });
      isRemoved = true;
    }
    await pruneUnused(d);
    return {
      isRemoved,
      isStillRunning: false,
      isStopRequested: own.state?.loaded === true,
      message: isRemoved ? `Đã dừng và gỡ tiến trình nghe tin nền (${label}).` : `Không có tiến trình nghe tin nền nào đang cài (${label}).`,
    };
  });
}

/** Who holds an instance's listener (a live lease). */
export interface ListenerHolder {
  holderKind: string;
  pid: number;
}

/**
 * Run `work` (a database upgrade) while the instance's own background listener is stopped, however it was installed.
 * Refused, with nothing changed, when the job's arguments cannot be read, when another process holds the listener, or
 * when a reinstall could not work (TCC). Refused with the data unchanged when the job does not exit in time: it is loaded
 * again once it has gone. A label another install uses is left alone: it never uses this data. When `work` throws, the
 * job that ran before is started again from its own plist.
 * `after` runs with the label still held, so no install or logout of this process falls between the work and its
 * `reinstall`: null when there was no listener (no job that ran, no plist that would start at the next macOS login).
 * The login lock is never taken here: a logout holds it while it waits for the label.
 */
function withListenerStopped<T, R>(
  config: ResolvedConfig, d: DaemonLaunchdDeps, holder: () => ListenerHolder | null, work: () => T,
  after: (value: T, reinstall: (() => Promise<DaemonInstallResult>) | null) => Promise<R>,
): Promise<R> {
  const label = labelFor(config, d);
  const hadSession = fs.existsSync(config.paths.sessionFile);
  return oneAtATime(label, async () => {
    const { job, own } = await ownJobToActOn(config, d);
    if (own.isJobUnreadable) assertOwnLabel(label, own);
    const isLoaded = own.state?.loaded === true;
    const ownPid = own.state?.pid ?? null;
    const assertNobodyElse = (isOurs: (pid: number) => boolean): void => {
      const other = holder();
      if (other === null || isOurs(other.pid)) return;
      const who = other.holderKind === "phone_sync" ? "Lần đồng bộ từ điện thoại" : other.holderKind === "listen" ? "Lệnh listen trong Terminal" : "Một tiến trình nghe tin khác";
      throw new DaemonLaunchdError("refused", `${who} (pid ${other.pid}) đang dùng dữ liệu này. Chờ nó xong hoặc dừng nó, rồi bấm Nâng cấp lại.`);
    };
    // while our job is loaded and launchd shows no pid, the holder can only be taken for ours
    assertNobodyElse((pid) => isLoaded && (ownPid === null || pid === ownPid));
    const hadListener = isLoaded || ownPlist(config, d, label) !== null;
    if (hadListener) assertReadableByLaunchd(config, d);
    const oldPlistFile = job?.job?.plistPath ?? LaunchdJobConfig.plistFile(label, d.home);
    const stopped = own.isLabelUsedElsewhere ? null : { plist: plistText(LaunchdJobConfig.plistFile(label, d.home)) };
    if (isLoaded) {
      const stuck = await bootoutAndWait(label, d);
      if (stuck) {
        keepLoading(label, oldPlistFile, job, d);
        throw new DaemonLaunchdError("refused", stillStoppingText(label, stuck, "Chưa nâng cấp gì.", oldPlistFile));
      }
    }
    let value: T;
    try {
      // someone may have taken the listener the moment ours let go: now only the pid we stopped is ours
      assertNobodyElse((pid) => isLoaded && pid === ownPid);
      value = work();
    } catch (err) {
      const why = SecretRedactionService.redactText((err as Error).message);
      if (!isLoaded) throw new DaemonLaunchdError("refused", `Chưa nâng cấp xong: ${why}`);
      throw new DaemonLaunchdError("refused", `Chưa nâng cấp xong: ${asSentence(why)} ${await loadAgain(label, oldPlistFile, { done: "Nghe tin nền đã chạy lại như cũ.", button: "Nâng cấp" }, d)}`);
    }
    // the caller installs the listener from this build; the old one is not brought back over it
    comebacks.delete(label);
    return after(value, hadListener ? () => installHeld(config, d, { hadSession, stopped }) : null);
  });
}

/**
 * `web` start (ADR-0008): every job this autostart installed (its plist runs a runtime copy) whose copy is not the
 * running build, or whose node is gone, is reinstalled on the current build and node. Jobs installed another way
 * (make daemon-install) are left alone, and so is everything when `web` runs from a git checkout, unless
 * ZANO_RELAY_DEV_REFRESH=1 (review finding 3: a developer's `web` must not move the owner's listener onto a work
 * build). An instance whose database still waits for Nâng cấp keeps its old listener: the new one would migrate it
 * as it starts. Never throws: a failure is logged and the job keeps running as it was.
 */
async function refreshInstalled(configs: readonly ResolvedConfig[], d: DaemonLaunchdDeps, log: Logger): Promise<string[]> {
  const refreshed: string[] = [];
  let copy: PackageCopy | null = null;
  const root = LaunchdJobConfig.runtimeRoot(d.home);
  if (isCheckout(d.packageDir) && (d.env ?? process.env).ZANO_RELAY_DEV_REFRESH !== "1") {
    const installed = configs.map((config) => labelFor(config, d)).filter((label) => autostartArguments(label, d) !== null);
    if (installed.length > 0) {
      log.info(`web chạy từ bản clone (git) nên không chuyển tiến trình nghe tin nền (${installed.join(", ")}) sang bản này; `
        + "đặt ZANO_RELAY_DEV_REFRESH=1 để chuyển. Đăng nhập QR hay Bật lại vẫn cài từ bản này.");
    }
    return refreshed;
  }
  for (const config of configs) {
    const label = labelFor(config, d);
    try {
      const args = autostartArguments(label, d);
      if (!args) continue;
      const { own } = await ownJob(config, d);
      if (!own.state?.loaded) continue;
      if (MigrationAdapter.isUpgradeNeeded(config.paths.dbFile)) {
        log.info(`Giữ nguyên tiến trình nghe tin nền ${label}: dữ liệu do bản cũ tạo, chờ bấm Nâng cấp trên trang cấu hình.`);
        continue;
      }
      copy ??= await PackageCopyAdapter.withRuntimeLock(root, () => PackageCopyAdapter.ensureCopy(d.packageDir, root));
      const isCurrent = args[1] === path.join(copy.packageDir, "dist", "cli.js") && fs.existsSync(args[0] ?? "");
      if (isCurrent) continue;
      await install(config, d);
      refreshed.push(label);
      log.info(`Tiến trình nghe tin nền ${label} đã chuyển sang bản ${copy.id}.`);
    } catch (err) {
      log.warn(`Không cập nhật được tiến trình nghe tin nền ${label}: ${SecretRedactionService.redactText((err as Error).message)}`);
    }
  }
  return refreshed;
}

/** The card's state and its one Vietnamese line (what to do, when there is something to do). */
function describe(o: {
  label: string; raw: LaunchdJobState | null; job: LaunchdKnownState | null; own: OwnLaunchdState; hasSession: boolean; isRefused: boolean;
  lease: { holderKind: string; pid: number } | null; loginFailures: number;
}): { state: ListenerCardState; message: string } {
  const check = `launchctl print gui/$(id -u)/${o.label}`;
  const job = o.own.state;
  if (o.raw === null) return { state: "unsupported", message: `Nghe tin nền tự động chỉ có trên macOS. Chạy tay: ${NPX_COMMAND} daemon.` };
  if (o.own.isJobUnreadable) return { state: "unknown", message: `Không đọc được tiến trình nền ${o.label} chạy config nào, nên trang không đụng tới nó. Xem: ${check}` };
  if (o.own.isLabelUsedElsewhere) {
    return { state: "label_used_elsewhere", message: `Nhãn ${o.label} đang chạy một bản cài khác (config hoặc thư mục dữ liệu khác), nên trang không đụng tới nó. Xem: ${check}` };
  }
  if (!o.hasSession) return { state: "needs_login", message: "Đăng nhập bằng mã QR ở mục Đăng nhập: nghe tin nền tự bật ngay sau đó." };
  if (o.isRefused) return { state: "needs_login", message: "Zalo đã huỷ phiên đã lưu. Đăng nhập lại bằng mã QR: nghe tin nền tự bật lại ngay sau đó." };
  if (!job?.loaded) return { state: "not_installed", message: "Nghe tin nền chưa bật cho tài khoản này. Bấm Bật lại." };
  if (!job.running) {
    const exit = o.job?.lastExitCode;
    return { state: "stopped", message: `Tiến trình nghe tin đã dừng${exit === null || exit === undefined ? "" : ` (mã thoát ${exit})`}. Bấm Bật lại.` };
  }
  if (o.lease?.holderKind === "daemon" && (job.pid === null || o.lease.pid === job.pid)) return { state: "listening", message: "Đang nghe tin mới và lưu vào máy, kể cả khi đóng trang này." };
  if (o.lease) {
    const who = o.lease.holderKind === "phone_sync" ? "lần đồng bộ từ điện thoại" : o.lease.holderKind === "listen" ? "lệnh listen" : "một tiến trình nền khác";
    return { state: "waiting", message: `Đang chờ ${who} (pid ${o.lease.pid}) nhả kết nối nghe: Zalo chỉ cho một nơi nghe mỗi tài khoản. Tự chạy tiếp khi xong.` };
  }
  return {
    state: "starting",
    message: o.loginFailures > 0
      ? `Chưa vào được Zalo (${o.loginFailures} lần liên tiếp, thường do mạng); tự thử lại.`
      : "Đang kết nối Zalo…",
  };
}

/** GET /instances/{i}/daemon: the listener card, from launchd itself, the lease heartbeat and the messages table. */
async function statusOf(ctx: UiInstanceContext, d: DaemonLaunchdDeps): Promise<Record<string, unknown>> {
  const { label, raw, job, own } = await ownJob(ctx.config, d);
  const lease = new ListenerLeaseRepository(ctx.db).liveLeases()[0] ?? null;
  const hasSession = CheckSessionUseCase.execute(ctx.config.paths.sessionFile) === "saved";
  const isRefused = InstanceModule.sessionCheckOf(ctx.config.paths, logFileOf(ctx.config)).state === "refused";
  const { state, message } = describe({ label, raw, job, own, hasSession, isRefused, lease, loginFailures: TrackLoginStreakUseCase.current(ctx.db)?.failures ?? 0 });
  const canReinstall = hasSession && !isRefused && !["unsupported", "unknown", "label_used_elsewhere"].includes(state);
  return {
    launchd_label: label,
    state,
    message,
    is_autostart: autostartArguments(label, d) !== null,
    pid: own.state?.running ? own.state.pid : null,
    last_exit_code: own.state?.loaded ? (job?.lastExitCode ?? null) : null,
    lease_holder: lease?.holderKind ?? null,
    lease_heartbeat_age_ms: lease ? Math.max(0, ctx.now() - lease.heartbeatAt) : null,
    last_message_at: new MessageRepository(ctx.db).lastListenedAt(),
    can_reinstall: canReinstall,
    ...ListenerBuildModule.describe({
      instance: ctx.config.instance.name, packageDir: d.packageDir, runtimeRoot: LaunchdJobConfig.runtimeRoot(d.home), lease, canReinstall,
      job: own.isJobUnreadable ? null : { isRunning: own.state?.running === true, pid: own.state?.pid ?? null, arguments: job?.job?.arguments ?? null },
    }),
  };
}

const httpError = (err: unknown): unknown =>
  err instanceof DaemonLaunchdError ? new UiHttpError(409, err.code, err.message) : err;

/** `GET /daemon` (the listener card) and `POST /daemon/install` (its Bật lại). There is no stop route (owner decision). */
function routes(d: DaemonLaunchdDeps): UiRoute[] {
  return [
    { method: "GET", path: "/daemon", handle: async (_req, ctx) => json(await statusOf(ctx, d)) },
    {
      method: "POST", path: "/daemon/install", handle: async (_req, ctx) => {
        if (CheckSessionUseCase.execute(ctx.config.paths.sessionFile) !== "saved") {
          throw new UiHttpError(409, "session_refused", `Chưa có phiên đăng nhập: đăng nhập bằng mã QR trước, nghe tin nền tự bật sau đó.`);
        }
        if (InstanceModule.sessionCheckOf(ctx.config.paths, logFileOf(ctx.config)).state === "refused") {
          throw new UiHttpError(409, "session_refused", "Zalo đã huỷ phiên đã lưu: đăng nhập lại bằng mã QR, nghe tin nền tự bật lại sau đó.");
        }
        try {
          const r = await install(ctx.config, d);
          ctx.log.info(`Bật lại nghe tin nền ${r.label} (bản ${r.copy.id}).`);
        } catch (err) {
          throw httpError(err);
        }
        return json(await statusOf(ctx, d), 202);
      },
    },
  ];
}

/** What the login and logout of the page need (LoginHttpDeps.autostart). */
function loginHooks(d: DaemonLaunchdDeps): { afterLogin(ctx: UiInstanceContext): Promise<void>; stopDaemon(ctx: UiInstanceContext): Promise<DaemonStopResult> } {
  return {
    afterLogin: async (ctx) => {
      try {
        const r = await install(ctx.config, d);
        ctx.log.info(`Đã bật nghe tin nền ${r.label} (launchd, bản ${r.copy.id}); nó chạy tiếp cả khi tắt trang.`);
      } catch (err) {
        // the card shows the state and Bật lại; the login itself stays a success
        ctx.log.warn(`Đăng nhập xong nhưng chưa bật được nghe tin nền: ${SecretRedactionService.redactText((err as Error).message)}`);
      }
    },
    stopDaemon: (ctx) => remove(ctx.config, d),
  };
}

/** Every instance's config that can be loaded (others are skipped: nothing of theirs is touched). */
function loadableConfigs(home: string): ResolvedConfig[] {
  return InstanceRegistryAdapter.knownInstanceNames(home)
    .map((name) => InstanceRegistryAdapter.loadInstance(name, home).config)
    .filter((c): c is ResolvedConfig => c !== null && c !== undefined);
}

/**
 * `uninstall` (developers; docs/development.md, not the README): stop and remove the background listener of every
 * instance and delete the runtime copies. Sessions, databases, configs and logs are kept.
 */
function register(program: Command, cli: CliDeps): void {
  program.command("uninstall")
    .description("Cho người phát triển: dừng và gỡ tiến trình nghe tin nền của mọi instance, xoá các bản chép chạy nền; giữ phiên, dữ liệu, config, log")
    .action(async () => {
      const d = defaultDeps(cli);
      const lines: string[] = [];
      let isAnyStillRunning = false;
      for (const config of loadableConfigs(d.home)) {
        const r = await remove(config, d);
        isAnyStillRunning ||= r.isStillRunning;
        lines.push(`${config.instance.name}: ${r.message}`);
      }
      const root = LaunchdJobConfig.runtimeRoot(d.home);
      const left = await PackageCopyAdapter.withRuntimeLock(root, () => {
        const inUse = copiesInUse(d);
        PackageCopyAdapter.pruneCopies(root, inUse);
        return inUse;
      });
      lines.push(left.size === 0
        ? `Đã xoá các bản chép chạy nền ở ${root}.`
        : `Giữ ${left.size} bản chép ở ${root}: vẫn có plist trong ~/Library/LaunchAgents chạy chúng.`);
      lines.push(`Phiên, dữ liệu và config vẫn còn. Đăng nhập lại trên trang cấu hình (${PAGE_COMMAND}) sẽ cài lại nghe tin nền.`);
      cli.out(lines.join("\n"));
      cli.exit(isAnyStillRunning ? 1 : 0);
    });
}

/** What delete-data checks and removes of the instance's background listener (DaemonLaunchdModule.listenerHold). */
export interface ListenerHold {
  /** why the listener could still use the instance's data (its job is loaded, or unreadable); null when nothing does */
  busy: string | null;
  /** the instance's own plist, when there is one (remove() deletes it) */
  plistFile: string | null;
  /** the runtime copy that plist runs, when no other plist runs it (remove() prunes it) */
  runtimeCopy: string | null;
}

/**
 * delete-data, before anything is deleted: whether this instance's launchd job could still use its data, and what of
 * it would go with the data. Read-only. A label used by another install (another HOME, config or data dir) never uses
 * this data, so it does not hold delete-data back; a job whose arguments cannot be read does (it might).
 */
async function listenerHold(config: ResolvedConfig, d: DaemonLaunchdDeps): Promise<ListenerHold> {
  const { label, raw, own } = await ownJob(config, d);
  const check = `launchctl print gui/$(id -u)/${label}`;
  let busy: string | null = null;
  if (raw !== null && own.isJobUnreadable) busy = `không đọc được tiến trình nền ${label} đang chạy config nào (xem: ${check})`;
  else if (raw !== null && own.state?.loaded) busy = `tiến trình nghe tin nền (${label}) vẫn đang chạy`;
  const plistFile = LaunchdJobConfig.plistFile(label, d.home);
  const args = raw !== null && fs.existsSync(plistFile) ? plistArguments(plistFile) : null;
  const spec: LaunchdJobSpec = { plistPath: plistFile, arguments: args, environment: {}, workingDirectory: null };
  if (args === null || !LaunchdJobConfig.isJobFor(spec, filesOf(config), d.userHome)) return { busy, plistFile: null, runtimeCopy: null };
  const root = LaunchdJobConfig.runtimeRoot(d.home);
  const cli = args[1];
  const id = cli !== undefined && isInside(cli, root) ? copyIdOf(cli, root) : null;
  const runtimeCopy = id !== null && !copiesInUse(d, plistFile).has(id) ? path.join(root, id) : null;
  return { busy, plistFile, runtimeCopy };
}

/** CLI `logout`'s part (SessionHandlerDeps.stopDaemon). */
function stopForLogout(config: ResolvedConfig, cli: CliDeps): Promise<DaemonStopResult> {
  return remove(config, defaultDeps(cli));
}

export const DaemonLaunchdModule = {
  defaultDeps, install, remove, withListenerStopped, httpError, listenerHold, refreshInstalled, statusOf, routes, loginHooks, loadableConfigs, register, stopForLogout,
} as const;
