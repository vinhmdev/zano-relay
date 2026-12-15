/**
 * The on-demand config UI (ADR-0007 §1–§3, §3 as amended 2026-12-10): `web` serves the page (dist/ui) and the local API
 * on 127.0.0.1 at a plain URL on a stable port, opens the browser and runs in the foreground until Ctrl+C or the page's
 * "Tắt trang" (`POST /api/v1/shutdown`). Composition root like `mcp_module.ts`: it opens instances through the CLI's own
 * resolver, mounts each feature's `*_http_handler.ts` routes, and owns the HTTP server, the request checks (Host,
 * Origin, Sec-Fetch-Site, JSON) and the static files. No ticket, no session token: loopback, the exact Host and
 * same-origin writes are the protection. It never holds the listener lease while the daemon runs (ADR-0002): phone
 * syncs go through `phone_sync_requests`. It is never a launchd job (owner decision 2026-12-10).
 */
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { InvalidArgumentError, type Command } from "commander";
import { DatabaseAdapter, type Db } from "../core/database/database_adapter.ts";
import { MigrationAdapter } from "../core/database/migration_adapter.ts";
import { LoggerAdapter, type Logger } from "../core/logging/logger_adapter.ts";
import { SecretRedactionService } from "../core/logging/secret_redaction_service.ts";
import { StaticFileAdapter } from "../core/network/static_file_adapter.ts";
import { BrowserOpenAdapter } from "../core/process/browser_open_adapter.ts";
import { LaunchdAdapter, type LaunchdJobState, type LaunchdKnownState } from "../core/process/launchd_adapter.ts";
import { CliContextAdapter, type CliDeps, type GlobalOpts } from "../shared/cli/cli_context_adapter.ts";
import { AppConfig, ConfigError } from "../shared/config/app_config.ts";
import { InstanceConfig } from "../shared/config/instance_config.ts";
import { InstanceRegistryAdapter } from "../shared/config/instance_registry_adapter.ts";
import { LaunchdJobConfig, type OwnLaunchdState } from "../shared/config/launchd_job_config.ts";
import { NPX_COMMAND } from "../shared/config/product_name_config.ts";
import { UiHttpError, UiResponseService } from "../shared/ui/ui_response_service.ts";
import type { UiInstanceContext, UiRequest, UiResponse, UiRoute } from "../shared/ui/ui_route_model.ts";
import type { ZaloClient } from "../shared/zalo/zalo_client_model.ts";
import { AgentAppHttpHandler, AgentAppLocatorAdapter, type AgentAppDeps } from "../domains/integration/agent_apps/index.ts";
import { ListAccountsUseCase } from "../domains/identity/account/index.ts";
import { CheckSessionUseCase, LoginHttpHandler, TrackLoginStreakUseCase, type LoginStateView, type QrLoginDriver, type SessionCheck } from "../domains/identity/session/index.ts";
import { ImportAllowlistUseCase, SendAttemptHttpHandler, SendSettingsHttpHandler } from "../domains/messaging/outbound/index.ts";
import { ConversationPolicyHttpHandler } from "../domains/messaging/send_policies/index.ts";
import { GetWebhookStatusUseCase, PingTargetHttpHandler } from "../domains/notification/webhook/index.ts";
import { CloudReviewHttpHandler, DiscardBlockedDraftsUseCase, DraftHttpHandler, ListDraftsUseCase } from "../domains/messaging/drafts/index.ts";
import { GetSyncStatusUseCase, SyncHttpHandler } from "../domains/sync/account_sync/index.ts";
import { ListenerLeaseRepository } from "../domains/sync/listener_leases/index.ts";
import { PhoneSyncRequestHttpHandler } from "../domains/sync/phone_sync_requests/index.ts";
import { DaemonLaunchdModule, type DaemonLaunchdDeps } from "./daemon_launchd_module.ts";
import { InstanceModule } from "./instance_module.ts";
import { InstanceUpgradeModule } from "./instance_upgrade_module.ts";

const { json, errorBody } = UiResponseService;

/**
 * The UI's stable port (ADR-0007 §1 as amended): the same on every run, so `http://127.0.0.1:8760/` can be bookmarked.
 * Below the HTTP MCP range (8765 for the default instance, 8766 upward for named ones). `--port` / `make web PORT=`
 * pins another; a busy port is an error, never a random fallback.
 */
const DEFAULT_UI_PORT = 8760;
/** The largest body (a draft edit). */
const MAX_BODY_BYTES = 64 * 1024;
/** How long shutdown waits for running work (sync, login, phone sync) to stop at its next step. */
const SHUTDOWN_WAIT_MS = 10_000;
const CSP = "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const INSTANCE_PATTERN = /^(default|[a-z0-9][a-z0-9-]{0,30})$/;
/** The command name in hints (ADR-0006). */
const CLI_NAME = NPX_COMMAND;

/** dist/bootstrap/ui_module.js → dist/ui (built by Vite from apps/config_ui). */
const defaultUiDir = (): string => path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "ui");

/** Shown when dist/ui has not been built (`npm run build` builds it). */
const PLACEHOLDER_PAGE = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Zano-relay</title></head>
<body><h1>Zano-relay</h1><p>Giao diện chưa được build. Chạy <code>npm run build</code> rồi mở lại <code>${CLI_NAME} web</code>.</p></body></html>`;

export interface UiServerOptions {
  /** the instance opened at start (a broken config fails here); its flags (--config, --data-dir) apply to it only */
  firstInstance: string;
  /** the instance `web` was started for (--instance, NAME=, $ZANO_RELAY_INSTANCE): the page opens on it; null = none named */
  startInstance?: string | null;
  /** --config / --data-dir / -v of the command line: they apply to the first instance only, as for any CLI command */
  globals: GlobalOpts;
  /** the port to listen on (DEFAULT_UI_PORT in production; 0 = any free port, for tests only) */
  port: number;
  log: Logger;
  connect: CliDeps["connect"];
  /** raw `launchctl print` of a label; whose job it is is decided here (ADR-0007 §17) */
  launchdJobState: (label: string) => Promise<LaunchdJobState | null>;
  kickstart: (label: string) => Promise<{ code: number } | null>;
  /** the home launchd gives the user's jobs (test seam; default: the password database's) */
  userHome?: string;
  /** test seam: the QR login (default zca-js) */
  loginDriver?: QrLoginDriver;
  uiDir?: string;
  home?: string;
  agentApps?: AgentAppDeps;
  now?: () => number;
  /**
   * The background listener's autostart (ADR-0008): installed after a QR login here, its card (`GET /daemon`,
   * `POST /daemon/install`), its removal on logout, and the stop around Nâng cấp (`POST /upgrade`). Absent = no autostart (the routes are not mounted).
   */
  daemonLaunchd?: DaemonLaunchdDeps;
}

export interface UiServer {
  origin: string;
  port: number;
  /** the plain URL the terminal prints: `http://127.0.0.1:<port>/` */
  url: string;
  /** resolves once the page asked to stop (`POST /shutdown`, answered first); the caller then closes */
  shutdownRequested: Promise<void>;
  close(): Promise<void>;
}

/** One opened instance: its context, why it cannot be opened, or that its database waits for Nâng cấp. */
type OpenedInstance = { ctx: UiInstanceContext; close(): void } | { error: string } | { isUpgradeNeeded: true };

/** launchd + lease → the contract's daemon state. */
function daemonState(job: LaunchdKnownState | null, leaseKind: string | null): "running" | "waiting" | "stopped" | "not_installed" | "unknown" {
  if (!job) return "unknown";
  if (!job.loaded) return "not_installed";
  if (!job.running) return "stopped";
  return leaseKind === "daemon" ? "running" : "waiting";
}

/** The live listener lease in a database file, read-only (null when there is none or the file cannot be read). */
function leaseIn(dbFile: string): { holderKind: string; pid: number; heartbeatAt: number } | null {
  return readOnlyIn(dbFile, (db) => new ListenerLeaseRepository(db).liveLeases()[0] ?? null, null);
}

/** Pending drafts in an instance's database, read-only; 0 for a database not migrated to drafts yet (or unreadable). */
function pendingDraftsIn(dbFile: string): number {
  return readOnlyIn(dbFile, (db) => new ListDraftsUseCase(db).countPending(), 0);
}

/** A read of another instance's database without claiming or migrating it; `fallback` when it cannot be read. */
function readOnlyIn<T>(dbFile: string, read: (db: Db) => T, fallback: T): T {
  if (!fs.existsSync(dbFile)) return fallback;
  let db: Db | null = null;
  try {
    db = DatabaseAdapter.openReadOnlyDatabase(dbFile);
    return read(db);
  } catch {
    return fallback;
  } finally {
    db?.close();
  }
}

/** The contract's LoginStateView: the one login state and its text (QA F4). */
const loginStateJson = (v: LoginStateView): Record<string, unknown> => ({ code: v.code, text: v.text, refused_at: v.refusedAt });

/**
 * The instance's own launchd job (ADR-0007 §17): a job with its label that runs another config is not its own, and one
 * whose arguments cannot be read is unknown.
 */
async function ownJob(ctx: UiInstanceContext, o: UiServerOptions): Promise<OwnLaunchdState> {
  const raw = await o.launchdJobState(ctx.config.instance.launchdLabel);
  return LaunchdJobConfig.ownState(raw, { configFile: ctx.config.source.path, dataDir: ctx.config.paths.dataDir }, o.userHome);
}

const daemonLogOf = (ctx: UiInstanceContext): string => `${ctx.config.instance.logDir}/daemon.log`;

/** The instance's login state, composed exactly as the CLI's `instance status` does (InstanceModule.loginOf). */
async function loginOfCtx(ctx: UiInstanceContext, o: UiServerOptions): Promise<{ own: OwnLaunchdState; sessionCheck: SessionCheck; loginState: LoginStateView }> {
  const own = await ownJob(ctx, o);
  const { sessionCheck, loginState } = InstanceModule.loginOf(ctx.config.paths, daemonLogOf(ctx), own.state);
  return { own, sessionCheck, loginState };
}

/** GET /instances/{i}/status (ADR-0007 §12.2). Secrets never appear. */
async function instanceStatus(ctx: UiInstanceContext, o: UiServerOptions): Promise<Record<string, unknown>> {
  const label = ctx.config.instance.launchdLabel;
  const { own, sessionCheck, loginState } = await loginOfCtx(ctx, o);
  const job = own.state;
  const lease = new ListenerLeaseRepository(ctx.db).liveLeases()[0] ?? null;
  const account = ListAccountsUseCase.execute(ctx.db)[0] ?? null;
  const webhook = GetWebhookStatusUseCase.execute(ctx.db, ctx.config.notify);
  const incident = webhook.openIncident;
  const sync = GetSyncStatusUseCase.overview(ctx.db, 1);
  return {
    name: ctx.name,
    is_default: ctx.config.instance.isDefault,
    account: account ? { zalo_uid: account.zaloUid, display_name: account.name } : null,
    daemon: {
      launchd_label: label, state: daemonState(job, lease?.holderKind ?? null), pid: job?.pid ?? null, is_label_used_elsewhere: own.isLabelUsedElsewhere,
      is_job_unreadable: own.isJobUnreadable,
      lease_holder: lease?.holderKind ?? null, lease_pid: lease?.pid ?? null, lease_heartbeat_age_ms: lease ? Math.max(0, ctx.now() - lease.heartbeatAt) : null,
    },
    session: {
      file_state: CheckSessionUseCase.execute(ctx.config.paths.sessionFile),
      // whether Zalo accepts it, and the one state every surface shows (QA F4)
      state: sessionCheck.state, refused_at: sessionCheck.refusedAt, refused_reason: sessionCheck.refusedReason, accepted_at: sessionCheck.acceptedAt,
      login_state: loginStateJson(loginState),
      login_unavailable_streak: TrackLoginStreakUseCase.current(ctx.db)?.failures ?? 0,
      open_incident_since: incident?.openedAt ?? null,
      // which incident: listener_kicked (another Zalo Web holds the listener), a lost session, …
      incident: incident ? { reason: incident.reason, since: incident.openedAt, ...snakeIncident(GetWebhookStatusUseCase.incidentSummary(incident.reason, ctx.config.instance.name)) } : null,
    },
    last_sync_finished_at: sync.lastSyncFinishedAt,
    webhook: {
      is_configured: webhook.enabled, url_masked: webhook.targets.find((t) => t.isEnabled)?.urlMasked ?? null, target_count: webhook.targets.filter((t) => t.isEnabled).length,
      pending_delivery_count: webhook.deliveries.pending, failed_delivery_count: webhook.deliveries.failed, last_delivered_at: webhook.lastDeliveredAt,
    },
    // config.yaml as it is now: the send switch can change while this page runs (ADR-0010)
    send: SendSettingsHttpHandler.describe(ctx),
    pending_draft_count: new ListDraftsUseCase(ctx.db, ctx.now).countPending(),
    // the Nháp screen (ADR-0007 §7.5) is built
    is_draft_feature_ready: true,
  };
}

const snakeIncident = (s: { isSessionLost: boolean; advice: string }): { is_session_lost: boolean; advice: string } => ({ is_session_lost: s.isSessionLost, advice: s.advice });

/** A percent-encoded path segment; a malformed escape (`%E0%A4%A`) is the caller's mistake: 400, not 500. */
function decodePart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new UiHttpError(400, "invalid_request", "Đường dẫn có ký tự mã hoá sai (%).");
  }
}

/** Route path `/sync-runs/:run_id` against `/sync-runs/7`. */
function matchPath(pattern: string, actual: string): Record<string, string> | null {
  const p = pattern.split("/");
  const a = actual.split("/");
  if (p.length !== a.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    const part = p[i] ?? "";
    const value = a[i] ?? "";
    if (part.startsWith(":")) {
      if (!value) return null;
      params[part.slice(1)] = decodePart(value);
    } else if (part !== value) return null;
  }
  return params;
}

class BodyTooLargeError extends Error {
  override name = "BodyTooLargeError";
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers["content-length"] ?? 0) > MAX_BODY_BYTES) {
      reject(new BodyTooLargeError());
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        req.removeAllListeners("data");
        req.removeAllListeners("end");
        reject(new BodyTooLargeError());
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/** The security headers every response carries (ADR-0007 §3). No CORS header is ever sent. */
function baseHeaders(isApi: boolean): Record<string, string> {
  return {
    "content-security-policy": CSP,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-origin",
    ...(isApi ? { "cache-control": "no-store" } : { "cache-control": "no-cache" }),
  };
}

function send(res: http.ServerResponse, isApi: boolean, r: UiResponse): void {
  if ("binary" in r) {
    res.writeHead(r.status, { ...baseHeaders(isApi), "content-type": r.binary.contentType, "cache-control": "no-store" });
    res.end(r.binary.body);
    return;
  }
  if (r.json === undefined) {
    res.writeHead(r.status, baseHeaders(isApi));
    res.end();
    return;
  }
  res.writeHead(r.status, { ...baseHeaders(isApi), "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(r.json));
}

const fail = (status: number, code: Parameters<typeof errorBody>[0], message: string): UiResponse => ({ status, json: errorBody(code, message) });

/** `web --port`: 1024–65535, the same range and message as http.port. */
function parsePort(v: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) throw new InvalidArgumentError(`Cổng HTTP phải trong khoảng 1024–65535 (đang là ${v})`);
  return n;
}

/**
 * Start the UI server on `port` (a busy port is a ConfigError, exit 78: never another port). Opens the first instance
 * at once, so a broken config fails here rather than in the browser; the others open lazily on their first request. A
 * database an older build made is not opened and not migrated: the page offers Nâng cấp for it (InstanceUpgradeModule).
 */
async function startServer(o: UiServerOptions): Promise<UiServer> {
  const now = o.now ?? Date.now;
  const home = o.home ?? os.homedir();
  const uiDir = o.uiDir ?? defaultUiDir();
  const stopping = new AbortController();
  const daemonLaunchd: DaemonLaunchdDeps | undefined = o.daemonLaunchd && { ...o.daemonLaunchd, signal: stopping.signal, log: o.log };
  const work = new Set<Promise<unknown>>();
  const track = (p: Promise<unknown>): void => {
    const settled = p.catch(() => {}).finally(() => work.delete(settled));
    work.add(settled);
  };
  let requestShutdown: () => void = () => {};
  const shutdownRequested = new Promise<void>((resolve) => { requestShutdown = resolve; });
  const instances = new Map<string, { ctx: UiInstanceContext; close(): void }>();

  const flagsOf = (name: string): GlobalOpts => (name === o.firstInstance ? { ...o.globals, instance: name } : { instance: name });

  /** Read-only, before the data dir is claimed or the database opened for writing. Throws on a broken config or file. */
  const isUpgradeNeeded = (name: string): boolean => {
    if (instances.has(name)) return false;
    const { instance, config, dataDir } = flagsOf(name);
    return MigrationAdapter.isUpgradeNeeded(AppConfig.loadAppConfig({ instance, config, dataDir }).paths.dbFile);
  };

  /** Opened instances are kept; anything else is not, so a config fixed while the UI runs opens on the next request. */
  const openInstance = (name: string): OpenedInstance => {
    const known = instances.get(name);
    if (known) return known;
    try {
      if (isUpgradeNeeded(name)) return { isUpgradeNeeded: true };
      const { config, log } = CliContextAdapter.resolveInstanceContext(flagsOf(name));
      const db = DatabaseAdapter.openDatabase(config.paths.dbFile);
      try {
        // only a new database has anything to apply here (the first run works from `web` alone)
        MigrationAdapter.migrate(db);
      } catch (err) {
        db.close();
        throw err;
      }
      let client: Promise<ZaloClient> | null = null;
      // one per logged-in session of this instance: Đăng xuất aborts it and starts the next
      let session = new AbortController();
      const ctx: UiInstanceContext = {
        name, db, config, log, signal: stopping.signal, track, now,
        zalo: () => {
          client ??= o.connect(config.paths, log).catch((err: unknown) => {
            client = null;
            throw err;
          });
          return client;
        },
        resetZalo: () => { client = null; },
        sessionSignal: () => AbortSignal.any([stopping.signal, session.signal]),
        endSession: () => {
          session.abort(new Error("đã đăng xuất"));
          session = new AbortController();
          client = null;
        },
      };
      const opened = { ctx, close: () => db.close() };
      instances.set(name, opened);
      return opened;
    } catch (err) {
      return { error: SecretRedactionService.redactText((err as Error).message) };
    }
  };

  const first = openInstance(o.firstInstance);
  if ("error" in first) throw new ConfigError(first.error);

  const routes: UiRoute[] = [
    { method: "GET", path: "/status", handle: async (_req, ctx) => json(await instanceStatus(ctx, o)) },
    ...LoginHttpHandler.routes({
      ...(o.loginDriver ? { driver: o.loginDriver } : {}), launchdJob: (ctx) => ownJob(ctx, o), kickstart: o.kickstart,
      sessionCheck: (ctx) => InstanceModule.sessionCheckOf(ctx.config.paths, daemonLogOf(ctx)),
      ...(daemonLaunchd ? { autostart: DaemonLaunchdModule.loginHooks(daemonLaunchd) } : {}),
      loginState: async (ctx) => {
        const { sessionCheck, loginState } = await loginOfCtx(ctx, o);
        return { session_check_state: sessionCheck.state, session_refused_at: sessionCheck.refusedAt, login_state: loginStateJson(loginState) };
      },
    }),
    ...SyncHttpHandler.routes(),
    ...PhoneSyncRequestHttpHandler.routes(),
    ...PingTargetHttpHandler.routes(),
    ...SendSettingsHttpHandler.routes(),
    ...SendAttemptHttpHandler.routes(),
    ...ConversationPolicyHttpHandler.routes({
      ensureImported: (ctx) => new ImportAllowlistUseCase(ctx.db, ctx.log, ctx.config.send.allowlist, ctx.now).executeAll(),
      onBlocked: (ctx, key) => DiscardBlockedDraftsUseCase.execute(ctx.db, key, ctx.now),
    }),
    ...DraftHttpHandler.routes(),
    ...CloudReviewHttpHandler.routes(),
    ...(daemonLaunchd ? DaemonLaunchdModule.routes(daemonLaunchd) : []),
  ];
  const agentApps = new AgentAppHttpHandler(() => o.agentApps ?? AgentAppLocatorAdapter.defaultDeps(), o.now ?? Date.now);

  /** One upgrade per instance at a time: a second press waits for the first and gets its answer. */
  const upgrades = new Map<string, Promise<UiResponse>>();
  const upgrade = (name: string, launchd: DaemonLaunchdDeps): Promise<UiResponse> => {
    const running = upgrades.get(name);
    if (running) return running;
    const work = (async (): Promise<UiResponse> => {
      let context: ReturnType<typeof CliContextAdapter.resolveInstanceContext>;
      try {
        context = CliContextAdapter.resolveInstanceContext(flagsOf(name));
      } catch (err) {
        throw new UiHttpError(422, "instance_unavailable", SecretRedactionService.redactText((err as Error).message));
      }
      try {
        const r = await InstanceUpgradeModule.execute(context.config, launchd, context.log);
        return json({ applied_migration_count: r.appliedMigrationCount, is_listener_reinstalled: r.isListenerReinstalled, message: r.message });
      } catch (err) {
        throw DaemonLaunchdModule.httpError(err);
      }
    })().finally(() => upgrades.delete(name));
    upgrades.set(name, work);
    track(work);
    return work;
  };

  /** GET /instances: every known instance, whether it can be opened, and its state (read-only; nothing is claimed). */
  const listInstances = async (): Promise<Record<string, unknown>> => {
    const all = await InstanceModule.listInstances({
      home, launchdJobState: o.launchdJobState, isPortFree: () => Promise.resolve(true), ...(o.userHome ? { userHome: o.userHome } : {}),
    });
    return {
      instances: all.map((s) => {
        const loaded = InstanceRegistryAdapter.loadInstance(s.name, home).config;
        const clash = loaded && !s.isDefault ? InstanceRegistryAdapter.findClashes(loaded, { servesHttp: false, home }).find((c) => c.refuse) : undefined;
        const error = s.configProblem ?? (clash ? `Trùng thư mục với instance "${clash.other}" (${clash.value})` : null);
        const dbFile = loaded?.paths.dbFile ?? path.join(s.dataDir, "missing.db");
        const lease = leaseIn(dbFile);
        let isOld = false;
        try {
          isOld = error === null && isUpgradeNeeded(s.name);
        } catch {
          // an unreadable database is reported by the instance's own routes (422)
        }
        return {
          name: s.name, is_default: s.isDefault, is_openable: error === null, error, is_upgrade_needed: isOld,
          account: s.account ? { zalo_uid: s.account.zaloUid, display_name: s.account.name } : null,
          session_state: s.session, session_check_state: s.sessionCheck.state, session_refused_at: s.sessionCheck.refusedAt,
          login_state: loginStateJson(s.loginState), daemon_state: daemonState(s.launchd, lease?.holderKind ?? null),
          pending_draft_count: pendingDraftsIn(dbFile),
        };
      }),
      start_instance: o.startInstance ?? null,
    };
  };

  const machineRoute = async (method: string, rest: string, req: UiRequest): Promise<UiResponse | null> => {
    if (method === "GET" && rest === "/instances") return json(await listInstances());
    if (method === "POST" && rest === "/shutdown") {
      o.log.info("Trang yêu cầu tắt (nút Tắt trang); đang tắt trang cấu hình…");
      return json({ message: `Đã tắt trang cấu hình. Mở lại bằng ${CLI_NAME} web.` }, 202);
    }
    return agentApps.handle(method, rest, req);
  };

  const instanceRoute = async (method: string, name: string, rest: string, req: Omit<UiRequest, "params">): Promise<UiResponse | null> => {
    if (!INSTANCE_PATTERN.test(name) || InstanceConfig.nameProblem(name) !== null || !InstanceRegistryAdapter.knownInstanceNames(home).includes(name)) {
      throw new UiHttpError(404, "not_found", `Không có instance "${name}"`);
    }
    if (method === "POST" && rest === "/upgrade" && daemonLaunchd) return upgrade(name, daemonLaunchd);
    for (const r of routes) {
      if (r.method !== method) continue;
      const params = matchPath(r.path, rest);
      if (!params) continue;
      const opened = openInstance(name);
      if ("error" in opened) throw new UiHttpError(422, "instance_unavailable", opened.error);
      if ("isUpgradeNeeded" in opened) {
        throw new UiHttpError(409, "upgrade_needed", "Dữ liệu này do một bản Zano-relay cũ tạo. Bấm Nâng cấp trên trang cấu hình để dùng tiếp.");
      }
      return r.handle({ ...req, params }, opened.ctx);
    }
    return null;
  };

  /**
   * The request checks that replace the ticket and session token (ADR-0007 §3 as amended): every write (non-GET) must
   * carry `Sec-Fetch-Site: same-origin`, `Origin` equal to the page's own origin (the Host it used, which passed the
   * Host check: same host, same port) and a JSON body type, so another page can neither post a form nor send a fetch
   * without a preflight that is never answered. A GET may omit `Sec-Fetch-Site` or send `none` (a typed address).
   */
  const refusal = (req: http.IncomingMessage, method: string, host: string): UiResponse | null => {
    const site = req.headers["sec-fetch-site"];
    const isWrite = method !== "GET";
    if (isWrite ? site !== "same-origin" : site !== undefined && site !== "same-origin" && site !== "none") return fail(403, "forbidden_origin", "Sec-Fetch-Site không phải same-origin");
    if (!isWrite) return null;
    if (req.headers.origin !== `http://${host}`) return fail(403, "forbidden_origin", "Origin không được phép");
    if (!/^application\/json(\s*;|$)/i.test(req.headers["content-type"] ?? "")) return fail(415, "unsupported_media_type", "Chỉ nhận application/json");
    return null;
  };

  const handleApi = async (req: http.IncomingMessage, url: URL, host: string): Promise<UiResponse> => {
    const method = req.method ?? "GET";
    const refused = refusal(req, method, host);
    if (refused) return refused;
    let body: unknown;
    if (method !== "GET") {
      let raw: Buffer;
      try {
        raw = await readBody(req);
      } catch (err) {
        if (err instanceof BodyTooLargeError) {
          req.resume();
          return fail(413, "payload_too_large", `Nội dung lớn hơn ${MAX_BODY_BYTES} byte`);
        }
        throw err;
      }
      if (raw.length > 0) {
        try {
          body = JSON.parse(raw.toString("utf8")) as unknown;
        } catch {
          return fail(422, "invalid_request", "JSON không hợp lệ");
        }
      }
    }
    const rest = url.pathname.slice("/api/v1".length);
    const request = { query: url.searchParams, body };
    const machine = await machineRoute(method, rest, { ...request, params: {} });
    if (machine) return machine;
    const m = /^\/instances\/([^/]+)(\/.*)$/.exec(rest);
    if (m) {
      const r = await instanceRoute(method, decodePart(m[1] ?? ""), m[2] ?? "", request);
      if (r) return r;
    }
    return fail(404, "not_found", "Không có đường dẫn này");
  };

  const server = http.createServer((req, res) => {
    const isApi = (req.url ?? "/").startsWith("/api/");
    void (async () => {
      const addr = server.address() as AddressInfo;
      const host = req.headers.host ?? "";
      // DNS rebinding: only the exact loopback host and port this server listens on
      if (host !== `127.0.0.1:${addr.port}` && host !== `localhost:${addr.port}`) return send(res, isApi, fail(403, "forbidden_host", "Host không được phép"));
      const url = new URL(req.url ?? "/", `http://${host}`);
      if (isApi) {
        if (!url.pathname.startsWith("/api/v1/")) return send(res, true, fail(404, "not_found", "Không có đường dẫn này"));
        const answer = await handleApi(req, url, host);
        // Tắt trang: answer first, then let the caller close (the page shows that the UI is off)
        if (url.pathname === "/api/v1/shutdown" && answer.status === 202) res.once("finish", () => requestShutdown());
        return send(res, true, answer);
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { ...baseHeaders(false), allow: "GET, HEAD" });
        return res.end();
      }
      const file = StaticFileAdapter.readStaticFile(uiDir, url.pathname);
      if (!file && (url.pathname === "/" || url.pathname === "/index.html")) {
        res.writeHead(200, { ...baseHeaders(false), "content-type": "text/html; charset=utf-8" });
        return res.end(req.method === "HEAD" ? undefined : PLACEHOLDER_PAGE);
      }
      if (!file) {
        res.writeHead(404, { ...baseHeaders(false), "content-type": "text/plain; charset=utf-8" });
        return res.end("Not found");
      }
      res.writeHead(200, { ...baseHeaders(false), "content-type": file.contentType });
      res.end(req.method === "HEAD" ? undefined : file.body);
    })().catch((err: unknown) => {
      if (err instanceof UiHttpError) return send(res, isApi, fail(err.status, err.code, err.message));
      o.log.warn(`Giao diện cấu hình: ${SecretRedactionService.redactText((err as Error).message)}`);
      if (!res.headersSent) send(res, isApi, fail(500, "refused", `Lỗi bên trong; xem terminal đang chạy \`${CLI_NAME} web\`.`));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", (err: NodeJS.ErrnoException) => {
      for (const opened of instances.values()) opened.close();
      instances.clear();
      reject(err.code === "EADDRINUSE"
        // never "open that address": whatever holds the port may be another user's lookalike page (ADR-0007 §3)
        ? new ConfigError(`Cổng ${o.port} đang bị một chương trình khác dùng, nên trang cấu hình không mở được. `
          + `Xem chương trình nào giữ cổng: lsof -nP -iTCP:${o.port} -sTCP:LISTEN. Trang không tự đổi cổng; `
          + `chọn cổng khác: ${CLI_NAME} web --port <cổng>.`)
        : err);
    });
    server.listen(o.port, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    // running work (sync, login, phone sync) stops at its next step; then the databases close
    stopping.abort();
    const pending = Promise.allSettled([...work]);
    await Promise.race([pending, new Promise<void>((r) => setTimeout(r, SHUTDOWN_WAIT_MS).unref())]);
    await new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
    for (const opened of instances.values()) opened.close();
    instances.clear();
  };

  return { origin, port, url: `${origin}/`, shutdownRequested, close };
}

/** `web` (see the module comment). */
function register(program: Command, cli: CliDeps): void {
  program.command("web")
    .summary(`Mở trang cấu hình (đăng nhập bằng QR, đồng bộ, trạng thái) tại http://127.0.0.1:${DEFAULT_UI_PORT}/`)
    .description(`Mở trang cấu hình tại http://127.0.0.1:${DEFAULT_UI_PORT}/ (chỉ máy này): đăng nhập bằng QR, đồng bộ, trạng thái, kết nối agent. Chạy tới khi Ctrl+C hoặc nút Tắt trang`)
    .option("--port <n>", `cổng 1024–65535 (mặc định ${DEFAULT_UI_PORT}; cổng bận thì báo lỗi, không tự đổi cổng)`, parsePort)
    .option("--no-open", "không tự mở trình duyệt, chỉ in địa chỉ")
    .action(async (opts: { port?: number; open: boolean }, cmd: Command) => {
      const g = cmd.optsWithGlobals<GlobalOpts>();
      const chosen = AppConfig.resolveInstance({ instance: g.instance });
      const log = LoggerAdapter.createLogger(g.verbose ? "debug" : "info");
      const daemonLaunchd = { ...DaemonLaunchdModule.defaultDeps(cli), log };
      const openUrl = cli.openUrl ?? ((url: string) => BrowserOpenAdapter.openUrl(url));
      const server = await startServer({
        firstInstance: chosen.name, startInstance: chosen.source === "default" ? null : chosen.name,
        globals: g, port: opts.port ?? DEFAULT_UI_PORT, log, connect: (paths, log) => cli.connect(paths, log),
        launchdJobState: cli.launchdJobState ?? ((label) => LaunchdAdapter.jobState(label)),
        kickstart: cli.launchdKickstart ?? ((label) => LaunchdAdapter.kickstart(label)),
        daemonLaunchd,
      });
      // a new build reaches every background listener this autostart installed (ADR-0008); never blocks the page
      void DaemonLaunchdModule.refreshInstalled(DaemonLaunchdModule.loadableConfigs(daemonLaunchd.home), daemonLaunchd, log);
      const names = InstanceRegistryAdapter.knownInstanceNames().join(", ");
      cli.out([
        "Trang cấu hình Zano-relay đang chạy (chỉ trên máy này):",
        `  ${server.url}`,
        `  (instance: ${names}; mở trước: ${chosen.name})`,
        "Tắt: Ctrl+C ở đây, hoặc nút \"Tắt trang\" trên trang.",
      ].join("\n"));
      if (opts.open && !(await openUrl(server.url))) cli.out("Không tự mở được trình duyệt; mở địa chỉ ở trên bằng tay.");
      await new Promise<void>((resolve) => {
        const off = cli.onSignal((sig) => {
          log.info(`Nhận ${sig}; đang tắt trang cấu hình…`);
          off();
          resolve();
        });
        void server.shutdownRequested.then(() => {
          off();
          resolve();
        });
      });
      await server.close();
      cli.out(`Đã tắt trang cấu hình. Mở lại: ${CLI_NAME} web.`);
      cli.exit(0);
    });
}

export const UiModule = { register, startServer } as const;
