/**
 * Named instances on this machine (ADR-0005): `instances` lists them, `instance create` scaffolds one (config + data
 * dir, no login), `instance status` shows one. Composition: config and markers (shared), launchd and port probes
 * (core), the session file and the account (identity). Nothing here logs in, starts or stops anything.
 */
import fs from "node:fs";
import os from "node:os";
import type { Command } from "commander";
import { DatabaseAdapter } from "../core/database/database_adapter.ts";
import { PortProbeAdapter } from "../core/network/port_probe_adapter.ts";
import { LaunchdAdapter, type LaunchdJobState, type LaunchdKnownState } from "../core/process/launchd_adapter.ts";
import { CliContextAdapter, type CliDeps } from "../shared/cli/cli_context_adapter.ts";
import { AppConfig, ConfigError, HTTP_HOST } from "../shared/config/app_config.ts";
import { DataPathConfig, type Paths } from "../shared/config/data_path_config.ts";
import { DEFAULT_HTTP_PORT, DEFAULT_INSTANCE, InstanceConfig, type InstanceLayout } from "../shared/config/instance_config.ts";
import { InstanceRegistryAdapter } from "../shared/config/instance_registry_adapter.ts";
import { LaunchdJobConfig } from "../shared/config/launchd_job_config.ts";
import { NPX_COMMAND, ProductNameConfig } from "../shared/config/product_name_config.ts";
import { ListAccountsUseCase } from "../domains/identity/account/index.ts";
import {
  CheckSessionUseCase, LoginStateService, type LoginStateInput, type LoginStateView, type SessionCheck, type SessionRefusal, type SessionState,
} from "../domains/identity/session/index.ts";
import { GetWebhookStatusUseCase } from "../domains/notification/webhook/index.ts";
import { ListenerLeaseRepository } from "../domains/sync/listener_leases/index.ts";
import { SyncStateRepository } from "../domains/sync/sync_state/index.ts";

/** One instance as `instances` / `instance status` report it. Secrets (token, webhook URL, cookies) never appear. */
export interface InstanceStatus {
  name: string;
  isDefault: boolean;
  configFile: string;
  configExists: boolean;
  /** why the config could not be read; null when it was (or there is none: defaults apply) */
  configProblem: string | null;
  dataDir: string;
  dataDirExists: boolean;
  /** instance named in `<data-dir>/instance.json`; null = no marker */
  marker: string | null;
  http: { enabled: boolean; port: number } | null;
  launchdLabel: string;
  logFile: string;
  /**
   * This instance's own launchd job (ADR-0007 §17): a job with the label that runs another config or data dir (another
   * HOME, --config, --data-dir) shows as not loaded. null = launchd not available (not macOS), or the job's arguments
   * cannot be read (`isLaunchdJobUnreadable`)
   */
  launchd: LaunchdKnownState | null;
  /** launchd has a job with this label, but it runs another config or data dir: not this instance's (QA F1) */
  isLaunchdLabelUsedElsewhere: boolean;
  /** launchd has a job with this label whose arguments cannot be read: unknown, `launchd` is null, never restarted */
  isLaunchdJobUnreadable: boolean;
  /**
   * What session.json holds, read without asking Zalo (the file state: `saved` = a real session is saved, not that
   * Zalo accepts it). Kept for compatibility; whether the account is logged in is `loginState` / `sessionCheck`.
   */
  session: SessionState;
  /** whether Zalo accepts it: the last login's verdict, the open incident, the listener's connect (QA F4) */
  sessionCheck: SessionCheck;
  /** the one login state every surface shows (LoginStateService): never "logged in" from the file alone */
  loginState: LoginStateView;
  /** Zalo accepts the saved session: true only when `sessionCheck.state` is "valid" */
  isLoggedIn: boolean;
  /** the account in its database (read-only look), null when there is none yet */
  account: { zaloUid: string; name: string | null } | null;
}

interface InstanceDeps {
  home: string;
  /** `launchctl print` of a label (raw: whose job it is is decided here, ADR-0007 §17) */
  launchdJobState: (label: string) => Promise<LaunchdJobState | null>;
  isPortFree: (host: string, port: number) => Promise<boolean>;
  /** the home launchd gives the user's jobs (test seam; default: the password database's, not $HOME) */
  userHome?: string;
}

const depsFrom = (cli: CliDeps): InstanceDeps => ({
  home: os.homedir(),
  launchdJobState: cli.launchdJobState ?? ((label) => LaunchdAdapter.jobState(label)),
  isPortFree: cli.isPortFree ?? PortProbeAdapter.isPortFree,
});

interface DatabaseFacts {
  account: InstanceStatus["account"];
  /** the open session incident (ADR-0004), as a refusal */
  incident: SessionRefusal | null;
  /** the live listener lease and whether its listener is connected now (its own connect/disconnect events) */
  listener: LoginStateInput["listener"];
  /** when that listener last connected (a connect needs a valid session) */
  connectedAt: number | null;
}

/** Runs `read` and gives `fallback` when the table is not there (a database from before that migration). */
function orElse<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

/**
 * The newest account, the open session incident and the listener's state, from a database opened read-only (never
 * created, never migrated); nothing when it cannot be read.
 */
function readDatabase(dbFile: string): DatabaseFacts {
  const nothing: DatabaseFacts = { account: null, incident: null, listener: null, connectedAt: null };
  let db;
  try {
    db = DatabaseAdapter.openReadOnlyDatabase(dbFile);
  } catch {
    return nothing;
  }
  try {
    const first = orElse(() => ListAccountsUseCase.execute(db)[0] ?? null, null);
    if (!first) return nothing;
    const open = orElse(() => GetWebhookStatusUseCase.openIncident(db), null);
    const lease = orElse(() => new ListenerLeaseRepository(db).liveLeases().find((l) => l.accountId === first.id) ?? null, null);
    const listen = orElse(() => new SyncStateRepository(db).get<{ connectedAt?: number | null }>(first.id, "listen"), null);
    const connectedAt = listen?.status === "running" && typeof listen.checkpoint?.connectedAt === "number" ? listen.checkpoint.connectedAt : null;
    return {
      account: { zaloUid: first.zaloUid, name: first.name },
      incident: open ? { at: open.openedAt, reason: open.reason } : null,
      // connected: this lease holder's listener said "connected" and has not said "disconnected" since
      listener: lease ? { holderKind: lease.holderKind, isConnected: connectedAt !== null && (listen?.updatedAt ?? 0) >= lease.acquiredAt } : null,
      connectedAt,
    };
  } finally {
    db.close();
  }
}

const LOG_TAIL_BYTES = 256 * 1024;
const LOG_REFUSED = "Không đăng nhập được bằng phiên đã lưu";
const LOG_CONNECTED = "Listener đã kết nối";

/**
 * The daemon log's last "could not log in with the saved session" and "listener connected" (ISO time at the start of
 * each line): the fallback for a refusal a daemon logged before it recorded session-check.json (QA F4).
 */
function readDaemonLog(logFile: string): { refusedAt: number | null; connectedAt: number | null } {
  let text: string;
  try {
    const fd = fs.openSync(logFile, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const length = Math.min(size, LOG_TAIL_BYTES);
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, size - length);
      text = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { refusedAt: null, connectedAt: null };
  }
  const lastAt = (needle: string): number | null => {
    const line = text.split("\n").reverse().find((l) => l.includes(needle));
    const at = line ? Date.parse(line.slice(0, line.indexOf(" "))) : NaN;
    return Number.isFinite(at) ? at : null;
  };
  return { refusedAt: lastAt(LOG_REFUSED), connectedAt: lastAt(LOG_CONNECTED) };
}

const daemonOf = (s: LaunchdKnownState | null): LoginStateInput["daemon"] =>
  s === null ? "unknown" : !s.loaded ? "not_installed" : s.running ? "running" : "stopped";

function readMarkerSafe(dataDir: string): string | null {
  try {
    return InstanceRegistryAdapter.readMarker(dataDir);
  } catch {
    return "(không đọc được)";
  }
}

/** Whether Zalo accepts the saved session, from every signal: session-check.json, the open incident, daemon.log. */
function sessionCheckFrom(paths: Paths, logFile: string, facts: DatabaseFacts): SessionCheck {
  const log = readDaemonLog(logFile);
  return CheckSessionUseCase.check(paths.dataDir, paths.sessionFile, {
    refusals: [...(facts.incident ? [facts.incident] : []), ...(log.refusedAt !== null ? [{ at: log.refusedAt, reason: "login_failed" }] : [])],
    acceptedAt: [facts.connectedAt, log.connectedAt].filter((t): t is number => t !== null),
  });
}

/**
 * The session check status shows, for gates that must agree with it: `login` without --force and the page's login
 * (QA F4 nit). The same evidence as `loginOf`, including the incident and the daemon.log fallback.
 */
function sessionCheckOf(paths: Paths, logFile: string): SessionCheck {
  return sessionCheckFrom(paths, logFile, readDatabase(paths.dbFile));
}

/**
 * The login state of one instance (LoginStateService over every signal: session-check.json, the open incident, the
 * listener's lease and connect, daemon.log); the one composition the CLI and the config UI share (QA F4). `launchd`
 * must already be the instance's own job (LaunchdJobConfig.ownState).
 */
function loginOf(paths: Paths, logFile: string, launchd: LaunchdKnownState | null): Pick<InstanceStatus, "sessionCheck" | "loginState" | "account"> {
  const facts = readDatabase(paths.dbFile);
  const sessionCheck = sessionCheckFrom(paths, logFile, facts);
  const loginState = LoginStateService.describe({ check: sessionCheck, daemon: daemonOf(launchd), listener: facts.listener });
  return { sessionCheck, loginState, account: facts.account };
}

async function statusOf(name: string, d: InstanceDeps): Promise<InstanceStatus> {
  const known = InstanceRegistryAdapter.loadInstance(name, d.home);
  const layout: InstanceLayout = known.layout;
  const config = known.config;
  const dataDir = config?.paths.dataDir ?? layout.dataDir;
  const paths = DataPathConfig.pathsFor(dataDir);
  const session = CheckSessionUseCase.execute(paths.sessionFile);
  const configFile = config?.source.path ?? layout.configFile;
  const logFile = `${layout.logDir}/daemon.log`;
  const own = LaunchdJobConfig.ownState(await d.launchdJobState(layout.launchdLabel), { configFile, dataDir }, d.userHome);
  const launchd = own.state;
  const { sessionCheck, loginState, account } = loginOf(paths, logFile, launchd);
  return {
    name, isDefault: layout.isDefault, configFile, configExists: fs.existsSync(configFile), configProblem: known.problem,
    dataDir, dataDirExists: fs.existsSync(dataDir), marker: readMarkerSafe(dataDir),
    http: config ? { enabled: config.http.enabled, port: config.http.port } : null,
    launchdLabel: layout.launchdLabel, logFile,
    launchd, isLaunchdLabelUsedElsewhere: own.isLabelUsedElsewhere, isLaunchdJobUnreadable: own.isJobUnreadable,
    session, sessionCheck, loginState, isLoggedIn: sessionCheck.state === "valid", account,
  };
}

/**
 * The launchd line. Advice is in the npx form the README uses (no `make`: an npx user has no clone): the background
 * listener installs itself after a QR login on the config page, and the page's Bật lại reinstalls it (ADR-0008).
 */
const launchdText = (st: InstanceStatus): string => {
  const s = st.launchd;
  const page = ProductNameConfig.cliCommand("web", st);
  const check = `xem: launchctl print gui/$(id -u)/${st.launchdLabel}`;
  if (st.isLaunchdJobUnreadable) return `không rõ (không đọc được nhãn ${st.launchdLabel} chạy config nào: launchctl print lỗi hoặc thiếu tham số; ${check})`;
  if (!s) return "không có (không phải macOS)";
  // never install advice here: installing boots out whatever job holds the label (QA 51b7e43 finding 2), and the
  // page leaves a label another install uses alone
  if (st.isLaunchdLabelUsedElsewhere) {
    return `chưa cài cho instance này (nhãn này đang được một bản cài khác dùng: config hoặc thư mục dữ liệu khác, vd. HOME khác; ${check}. `
      + "Trang cấu hình không đụng tới job đó)";
  }
  if (!s.loaded) return `chưa cài (mở trang cấu hình: ${page}; đăng nhập QR xong thì tiến trình nền tự cài; thẻ Nghe tin mới có nút Bật lại thì bấm nút đó để cài lại)`;
  return s.running ? `đang chạy${s.pid ? ` (pid ${s.pid})` : ""}` : "đã nạp, không chạy";
};

/** The login line: LoginStateService's text, plus what to do (QA F4). */
function loginText(s: InstanceStatus): string {
  // the page first, in the npx form (QA 51b7e43 F5); --instance opens that instance's screen
  const page = ProductNameConfig.cliCommand("web", s);
  if (s.session === "fake") return "Chưa đăng nhập (phiên của client giả)";
  if (s.session === "invalid") return `Chưa đăng nhập (session.json hỏng: đăng nhập lại trên trang cấu hình, ${page})`;
  if (s.loginState.code === "not_logged_in") return `Chưa đăng nhập (đăng nhập trên trang cấu hình: ${page})`;
  if (s.loginState.code === "logged_out") return `${s.loginState.text}: đăng nhập lại trên trang cấu hình, ${page}`;
  return s.loginState.text;
}

function describe(s: InstanceStatus): string {
  const lines = [
    `${s.name}${s.isDefault ? " (instance mặc định)" : ""}`,
    `  config:    ${s.configFile}${s.configExists ? "" : " (chưa có: dùng mặc định)"}${s.configProblem ? `\n             LỖI: ${s.configProblem.split("\n").join("\n             ")}` : ""}`,
    `  data dir:  ${s.dataDir}${s.dataDirExists ? "" : " (chưa có)"}${s.marker && s.marker !== s.name ? `  ⚠ instance.json ghi "${s.marker}"` : ""}`,
    `  http:      ${s.http ? `cổng ${s.http.port}${s.http.enabled ? " (bật)" : " (tắt)"}` : "?"}`,
    `  launchd:   ${s.launchdLabel} — ${launchdText(s)}`,
    `  đăng nhập: ${loginText(s)}${s.account ? ` — tài khoản ${s.account.zaloUid}${s.account.name ? ` (${s.account.name})` : ""}` : ""}`,
  ];
  return lines.join("\n");
}

/** Every known instance, default first. */
async function listInstances(d: InstanceDeps): Promise<InstanceStatus[]> {
  const out: InstanceStatus[] = [];
  for (const name of InstanceRegistryAdapter.knownInstanceNames(d.home)) out.push(await statusOf(name, d));
  return out;
}

/** Lowest port above the default instance's that no known instance has configured and nothing listens on. */
async function pickPort(taken: Map<number, string>, d: InstanceDeps): Promise<number> {
  for (let port = DEFAULT_HTTP_PORT + 1; port <= 65535; port++) {
    if (!taken.has(port) && await d.isPortFree(HTTP_HOST, port)) return port;
  }
  throw new ConfigError("Không còn cổng trống từ 8766 trở lên; chọn cổng bằng --port");
}

/**
 * Scaffold a named instance: its data dir (0700, with its marker) and its config.yaml (0600: data_dir, a unique
 * http.port, a fresh token, sending off, webhook off). No login. Refuses an invalid or reserved name, the default
 * instance, an existing config (unless `force`), a port another instance has configured or something listens on.
 */
async function createInstance(name: string, opts: { port?: number | undefined; force?: boolean }, d: InstanceDeps): Promise<{ layout: InstanceLayout; port: number; overwritten: boolean }> {
  const problem = InstanceConfig.nameProblem(name);
  if (problem) throw new ConfigError(problem);
  if (name === DEFAULT_INSTANCE) throw new ConfigError(`Instance mặc định đã có sẵn (cấu hình: ${NPX_COMMAND} init-config); đặt tên khác cho instance mới.`);
  const layout = InstanceConfig.layoutFor(name, d.home);
  if (fs.existsSync(layout.configFile) && !opts.force) {
    throw new ConfigError(`Instance "${name}" đã có cấu hình ${layout.configFile}; không ghi đè (dùng --force nếu thật sự muốn thay).`);
  }
  const taken = InstanceRegistryAdapter.configuredPorts(name, d.home);
  let port: number;
  if (opts.port !== undefined) {
    port = opts.port;
    if (port < 1024 || port > 65535) throw new ConfigError(`--port phải trong khoảng 1024–65535 (đang là ${port})`);
    const owner = taken.get(port);
    if (owner) throw new ConfigError(`Cổng ${port} đã được instance "${owner}" cấu hình; chọn cổng khác (hoặc bỏ --port để tự chọn).`);
    if (!(await d.isPortFree(HTTP_HOST, port))) throw new ConfigError(`Cổng ${port} đang có chương trình khác nghe (lsof -nP -iTCP:${port} -sTCP:LISTEN); chọn cổng khác.`);
  } else {
    port = await pickPort(taken, d);
  }
  InstanceRegistryAdapter.claimDataDir(layout, layout.dataDir);
  const res = AppConfig.writeExampleConfig(layout.configFile, layout.dataDir, !!opts.force, { ...layout, port });
  return { layout, port, overwritten: res.overwritten };
}

/** `--json` help: `session` is the file state; the login state is elsewhere (QA F4 nit). */
const JSON_HELP = "xuất JSON. session = file session.json chứa gì (saved: có phiên đã lưu, chưa chắc Zalo nhận); đã đăng nhập hay chưa: "
  + "loginState (và sessionCheck.state); isLoggedIn đúng chỉ khi sessionCheck.state là valid";

function register(program: Command, cli: CliDeps): void {
  program.command("instances")
    .description("Liệt kê các instance (mỗi instance một tài khoản Zalo): config, thư mục dữ liệu, cổng HTTP, nhãn launchd và trạng thái, trạng thái đăng nhập")
    .option("--json", JSON_HELP)
    .action(async (opts: { json?: boolean }) => {
      const all = await listInstances(depsFrom(cli));
      cli.out(opts.json ? JSON.stringify(all, null, 2) : all.map(describe).join("\n\n"));
    });

  const instance = program.command("instance").description("Quản lý instance (ADR-0005): create, status");
  instance.command("create <name>")
    .description("Tạo instance mới: config.yaml riêng (0600, cổng HTTP riêng, gửi tin TẮT, webhook TẮT) và thư mục dữ liệu riêng. Không đăng nhập")
    .option("--port <n>", "cổng HTTP MCP (mặc định: cổng trống đầu tiên từ 8766)", CliContextAdapter.intArg("port", 1))
    .option("--force", "ghi đè config.yaml đã có của instance này")
    .action(async (name: string, opts: { port?: number; force?: boolean }) => {
      const res = await createInstance(name, opts, depsFrom(cli));
      const named = { name, isDefault: false };
      cli.out([
        `${res.overwritten ? "Đã ghi đè" : "Đã tạo"} instance "${name}":`,
        `  config:   ${res.layout.configFile} (mode 0600; gửi tin TẮT, webhook TẮT, http.enabled: false)`,
        `  data dir: ${res.layout.dataDir}`,
        `  cổng:     ${res.port}`,
        `  launchd:  ${res.layout.launchdLabel}`,
        "Tiếp theo:",
        `  ${ProductNameConfig.cliCommand("web", named)}   # đăng nhập: quét QR bằng điện thoại của tài khoản này`,
        "  Trên macOS, đăng nhập xong thì trang tự cài và bật tiến trình nghe tin nền cho instance này.",
        `  ${ProductNameConfig.cliCommand("ping-targets add --label TÊN", named)}   # thêm nơi nhận báo tin (hoặc thêm trên trang)`,
        `  ${ProductNameConfig.cliCommand("instance status", named)}   # kiểm trạng thái`,
      ].join("\n"));
    });
  instance.command("status")
    .description("Trạng thái của một instance (--instance / $ZANO_RELAY_INSTANCE; mặc định: instance mặc định)")
    .option("--json", JSON_HELP)
    .action(async (opts: { json?: boolean }, cmd: Command) => {
      const g = cmd.optsWithGlobals<{ instance?: string }>();
      const layout = AppConfig.resolveInstance({ instance: g.instance });
      InstanceRegistryAdapter.assertCreated(layout);
      const s = await statusOf(layout.name, depsFrom(cli));
      cli.out(opts.json ? JSON.stringify(s, null, 2) : `${describe(s)}\n  log:       ${s.logFile}`);
    });
}

export const InstanceModule = { register, listInstances, statusOf, createInstance, loginOf, sessionCheckOf } as const;
