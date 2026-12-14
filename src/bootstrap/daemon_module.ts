/**
 * The daemon: the one long-running process that owns the account's Zalo web listener (lease
 * holder kind "daemon") and, optionally, serves the HTTP MCP on 127.0.0.1 from the same process.
 * stdio MCP instances read the same SQLite file and never listen themselves.
 */
import { setTimeout as delay } from "node:timers/promises";
import type { Db } from "../core/database/database_adapter.ts";
import type { DownloadPolicy } from "../core/network/https_download_adapter.ts";
import type { Logger } from "../core/logging/logger_adapter.ts";
import { ConfigError, type ResolvedConfig } from "../shared/config/app_config.ts";
import type { ListenerControl } from "../shared/mcp/mcp_tool_context_model.ts";
import type { ZaloClient } from "../shared/zalo/zalo_client_model.ts";
import { ListAccountsUseCase } from "../domains/identity/account/index.ts";
import { LoginUnavailableError, SessionExpiredError, TrackLoginStreakUseCase } from "../domains/identity/session/index.ts";
import { RunCloudReviewUseCase } from "../domains/messaging/drafts/index.ts";
import { ExecuteOutboundActionUseCase } from "../domains/messaging/outbound/index.ts";
import { DownloadAttachmentUseCase } from "../domains/media/media_files/index.ts";
import { RunWebhookUseCase, type WebhookRunDeps } from "../domains/notification/webhook/index.ts";
import { AccountSyncBusyError, DEFAULT_PERIODIC_SYNC, PeriodicSyncUseCase, SyncNowUseCase } from "../domains/sync/account_sync/index.ts";
import { ServePhoneSyncRequestsUseCase, type PhoneSyncOutcome } from "../domains/sync/phone_sync_requests/index.ts";
import { CheckListenerFreeUseCase, ListenerBlockedError, RunListenerUseCase, type ListenerSummary } from "../domains/sync/listener/index.ts";
import { McpModule, type HttpHandle } from "./mcp_module.ts";
import { PAGE_COMMAND, ProductNameConfig } from "../shared/config/product_name_config.ts";

export interface DaemonOptions {
  db: Db;
  config: ResolvedConfig;
  log: Logger;
  connect: () => Promise<ZaloClient>;
  /** install the stop handler (SIGINT/SIGTERM in production); returns an uninstall function */
  onStop: (stop: () => void) => () => void;
  /** test seams */
  listenerDeps?: ConstructorParameters<typeof RunListenerUseCase>[4];
  periodicSync?: Partial<typeof DEFAULT_PERIODIC_SYNC>;
  sleep?: (ms: number) => Promise<void>;
  downloadPolicy?: DownloadPolicy;
  /** re-save the session's cookies after the listener stops (they may have been refreshed) */
  onSessionRefresh?: (client: ZaloClient) => void;
  /**
   * When another live process holds the listener lease: false (default) → return "blocked" at
   * once; true (`daemon --launchd`) → wait here, re-reading SQLite every `leasePollMs`, so
   * launchd never restart-loops and nothing logs in to Zalo while waiting (QA D2).
   */
  waitForListener?: boolean;
  leasePollMs?: number;
  /** test seam for the lease preflight */
  leaseDeps?: Parameters<typeof CheckListenerFreeUseCase.execute>[1];
  /** called once the listener lease is held and HTTP (if any) is up */
  onReady?: (info: { http: HttpHandle | null; listener: ListenerControl }) => void;
  /** test seams for the webhook (clock, fetch, poll interval) */
  webhookDeps?: WebhookRunDeps;
  /**
   * `daemon --launchd`: when the login cannot reach Zalo, wait (1 min, 2, 5, 10, then 15 min by the
   * streak's length; SIGTERM ends it) before the run fails with exit 1, so launchd's restart does not
   * log in to Zalo every 60 s for days (ADR-0004 §7).
   */
  loginBackoff?: boolean;
  /** test seam: the clock of the login-failure streak */
  now?: () => number;
  /** test seam: how often the config UI's phone sync requests are looked for (ADR-0007 §5) */
  phoneSyncPollMs?: number;
  /** test seam: how often drafts and "Cloud của tôi" are looked at (ADR-0007 §7.2) */
  cloudReviewPollMs?: number;
  /** tests: how long the listener must have been connected before Cloud replies are read (default 20 s) */
  cloudReviewCatchUpSettleMs?: number;
}

export type DaemonOutcome =
  | { status: "stopped"; summary: ListenerSummary | null }
  | { status: "blocked"; message: string };

/** How often a waiting daemon re-checks the listener lease (a quarter of LEASE_STALE_MS). */
const LEASE_POLL_MS = 15_000;

/**
 * QA D2: read-only lease check before any Zalo login. Returns the blocking message (no wait) or
 * null once the lease is free; a stop signal while waiting also returns null with stopped = true.
 * The wait between polls ends at once on a stop signal (QA round 2, N1), so `launchctl bootout` /
 * `kickstart -k` never stall for up to a poll interval.
 */
async function preflight(o: DaemonOptions): Promise<{ blocked: string | null; stopped: boolean }> {
  let busy = CheckListenerFreeUseCase.execute(o.db, o.leaseDeps);
  if (!busy) return { blocked: null, stopped: false };
  if (!o.waitForListener) return { blocked: busy, stopped: false };
  const pollMs = o.leasePollMs ?? LEASE_POLL_MS;
  const stop = new AbortController();
  const stopped = new Promise<void>((r) => stop.signal.addEventListener("abort", () => r(), { once: true }));
  const uninstall = o.onStop(() => stop.abort());
  // announced only once the stop handler is in place: a SIGTERM sent on seeing this line is handled (exit 143), never
  // the default action
  o.log.warn(`${busy} Daemon chờ tới khi listener rảnh (kiểm tra lại mỗi ${Math.round(pollMs / 1000)}s).`);
  // the default sleep clears its timer on stop; an injected one is raced against the stop
  const sleep = o.sleep ?? ((ms: number) => delay(ms, undefined, { signal: stop.signal }).catch(() => {}));
  try {
    while (busy && !stop.signal.aborted) {
      await Promise.race([sleep(pollMs), stopped]);
      if (stop.signal.aborted) break;
      busy = CheckListenerFreeUseCase.execute(o.db, o.leaseDeps);
    }
  } finally {
    uninstall();
  }
  if (!stop.signal.aborted) o.log.info("Listener đã rảnh; daemon tiếp tục.");
  return { blocked: null, stopped: stop.signal.aborted };
}

/** Run `fn` with a signal that aborts on SIGINT/SIGTERM (o.onStop), then uninstall that handler. */
async function holdUntilStopped(o: DaemonOptions, fn: (hold: AbortSignal) => Promise<void>): Promise<void> {
  const hold = new AbortController();
  const off = o.onStop(() => hold.abort());
  try {
    await fn(hold.signal);
  } finally {
    off();
  }
}

/** Wait `ms`, or less when `signal` aborts (o.sleep is a test seam and is raced against the signal). */
async function waitOrStop(o: DaemonOptions, ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const sleep = o.sleep ?? ((t: number) => delay(t, undefined, { signal }).catch(() => {}));
  const aborted = new Promise<void>((r) => signal.addEventListener("abort", () => r(), { once: true }));
  await Promise.race([sleep(ms), aborted]);
}

/** "1 phút", "15 phút", "45 giây". */
const duration = (ms: number): string => (ms >= 60_000 ? `${Math.round(ms / 60_000)} phút` : `${Math.round(ms / 1000)} giây`);

/**
 * The login could not reach Zalo (ADR-0004 §7). Count the run in the streak; past the threshold
 * (30 min or 15 runs in a row) open a `login_unavailable` incident, whose notification goes out once,
 * and push it. With `loginBackoff` (launchd) wait out the backoff before returning (SIGTERM ends it),
 * holding the notification meanwhile. The caller then rethrows: exit 1, launchd starts the daemon again.
 */
async function loginUnavailable(o: DaemonOptions, webhook: RunWebhookUseCase | null): Promise<void> {
  const v = TrackLoginStreakUseCase.recordUnavailable(o.db, o.now);
  const pauseMs = o.loginBackoff ? v.backoffMs : 0;
  o.log.warn(`Lần thứ ${v.streak.failures} liên tiếp đăng nhập không tới được Zalo (lần đầu lúc ${new Date(v.streak.firstFailedAt).toISOString()}).`
    + (pauseMs > 0 ? ` Chờ ${duration(pauseMs)} rồi thoát (mã 1) để launchd chạy lại; dừng bằng SIGTERM.` : ""));
  if (v.report && !webhook) {
    o.log.error("Đăng nhập không tới được Zalo quá lâu (mất phiên: login_unavailable). Webhook tắt nên không báo đi đâu được; kiểm tra mạng, "
      + `nếu mạng ổn mà vẫn lỗi: đăng nhập lại trên trang cấu hình (${PAGE_COMMAND}).`);
  }
  const wait = new AbortController();
  const off = o.onStop(() => wait.abort());
  try {
    // without a wait the notification gets its quick attempts only; with one, it is retried until the wait ends
    const report = v.report && webhook ? webhook.reportSessionLost("login_unavailable", pauseMs > 0 ? { hold: wait.signal } : {}) : Promise.resolve();
    if (pauseMs > 0) await waitOrStop(o, pauseMs, wait.signal);
    wait.abort();
    await report;
  } finally {
    off();
  }
}

/** Queue auto-downloads one at a time, off the listener's event path. */
function autoDownloader(o: DaemonOptions): ((messageId: number) => void) | undefined {
  const policy = o.config.media.autoDownload;
  if (policy === "off") return undefined;
  const media = new DownloadAttachmentUseCase(o.db, o.config.paths.mediaDir, {
    maxBytes: o.config.media.maxBytes, timeoutMs: o.config.media.downloadTimeoutMs,
    allowedHosts: o.config.media.allowedHosts, ...(o.downloadPolicy ? { policy: o.downloadPolicy } : {}),
  });
  let tail: Promise<void> = Promise.resolve();
  return (messageId) => {
    tail = tail.then(() => media.autoDownload(messageId, policy, o.log));
  };
}

/** One phone sync over the daemon's listener for a request of the config UI; "busy" while another sync runs. */
async function runPhoneSync(syncNow: SyncNowUseCase, since: number): Promise<PhoneSyncOutcome> {
  try {
    const s = await syncNow.execute({ kind: "phone", since });
    if (s.errors.length > 0 && s.phoneConversations === 0) throw new Error(s.errors.join("; "));
    return {
      status: "done",
      result: { phone_conversations: s.phoneConversations, phone_unresolved: s.phoneUnresolved, messages_new: s.ingest.messagesInserted, messages_updated: s.ingest.messagesUpdated, api_calls: s.apiCalls, errors: s.errors },
    };
  } catch (err) {
    if (err instanceof AccountSyncBusyError) return { status: "busy" };
    throw err;
  }
}

/**
 * Draft review in "Cloud của tôi" (ADR-0007 §7.2 to §7.4): only the listener's owner hears the owner's replies there,
 * so it lives here. Notices and answers go out as origin `system`, approved drafts as `owner_zalo`, through the same
 * write pipeline as the MCP tools. `isLinkedCloudThread` is left to its default, the link in `cloud_threads` that this
 * loop records, so `system` posts reach that thread only.
 */
function createCloudReview(o: DaemonOptions, ctx: ReturnType<typeof McpModule.createContext>, client: ZaloClient, control: ListenerControl, listener: RunListenerUseCase): RunCloudReviewUseCase | null {
  const account = ListAccountsUseCase.execute(o.db).find((a) => a.zaloUid === client.ownId);
  if (!account) {
    // never stop the listener for this: the Cloud review just stays off in this run
    o.log.warn(`Duyệt nháp trong "Cloud của tôi" không chạy: không có tài khoản ${client.ownId} trong kho lưu trữ`);
    return null;
  }
  const outbound = new ExecuteOutboundActionUseCase({
    db: o.db, send: o.config.send, configFile: o.config.source.path,
    turnOnHint: { page: ProductNameConfig.cliCommandForConfig("web", o.config), cli: ProductNameConfig.cliCommandForConfig("config send on", o.config) },
    maxFileBytes: o.config.media.maxBytes, log: o.log, now: () => ctx.now(), zalo: () => Promise.resolve(client), pacer: (uid) => ctx.pacer(uid),
    listenerReady: () => control.ready(),
  });
  return new RunCloudReviewUseCase(
    { db: o.db, accountId: account.id, ownUid: client.ownId, outbound, listenerReadyForMs: () => listener.readyForMs(), log: o.log, now: () => ctx.now() },
    { configFile: o.config.source.path, isDryRun: o.config.send.dryRun, ...(o.cloudReviewPollMs ? { pollMs: o.cloudReviewPollMs } : {}),
      ...(o.cloudReviewCatchUpSettleMs !== undefined ? { catchUpSettleMs: o.cloudReviewCatchUpSettleMs } : {}) },
  );
}

async function run(o: DaemonOptions): Promise<DaemonOutcome> {
  let http: HttpHandle | null = null;
  const wantsListener = o.config.listener.mode !== "off";
  if (!wantsListener && !o.config.http.enabled) {
    throw new ConfigError("listener.mode: off và HTTP MCP cũng tắt: daemon không có việc gì để làm");
  }
  // QA D1: every setting is checked before the Zalo login (the YAML itself was validated on load)
  if (o.config.http.enabled) McpModule.validateHttpConfig(o.config);

  if (!wantsListener) {
    await McpModule.assertHttpPortFree(o.config);
    const ctx = McpModule.createContext({ db: o.db, config: o.config, log: o.log, connect: o.connect, ...(o.downloadPolicy ? { downloadPolicy: o.downloadPolicy } : {}) });
    http = await McpModule.serveHttp(ctx);
    o.onReady?.({ http, listener: ctx.listener });
    await new Promise<void>((resolve) => {
      const uninstall = o.onStop(() => {
        uninstall();
        resolve();
      });
    });
    await http.close();
    return { status: "stopped", summary: null };
  }

  const pre = await preflight(o);
  if (pre.blocked) return { status: "blocked", message: pre.blocked };
  if (pre.stopped) return { status: "stopped", summary: null };
  // ADR-0005: a port someone else listens on fails here, before the login (after the lease wait: a daemon of this
  // instance that still runs holds both, and the waiting one must keep waiting rather than fail on the port)
  if (o.config.http.enabled) await McpModule.assertHttpPortFree(o.config);

  // the webhook lives in the listener owner only (ADR-0004); the preflight above just found the lease free
  const webhook = RunWebhookUseCase.create(o.db, o.config.notify, o.config.instance.name, o.log, o.webhookDeps);
  let client: ZaloClient;
  try {
    client = await o.connect();
  } catch (err) {
    // Zalo unreachable at login: counted, spaced out, and reported only past a threshold (ADR-0004 §7).
    if (err instanceof LoginUnavailableError) await loginUnavailable(o, webhook);
    // A dead session at startup (under launchd the process then exits 0 and is not restarted): send the
    // session_lost notification first, staying until it is out (QA D1). It also ends a streak of
    // unreachable logins: Zalo answered.
    if (err instanceof SessionExpiredError) {
      TrackLoginStreakUseCase.end(o.db);
      if (webhook) await holdUntilStopped(o, (hold) => webhook.reportSessionLost(err.reason, { hold }));
    }
    throw err;
  }
  const ended = TrackLoginStreakUseCase.end(o.db);
  if (ended) o.log.info(`Đăng nhập được vào Zalo sau ${ended.failures} lần liên tiếp không tới được; đếm lại từ đầu.`);
  const onAttachmentsStored = autoDownloader(o);
  const listener = new RunListenerUseCase(o.db, client, o.log, {
    catchUp: o.config.listener.catchUp, maxReconnects: o.config.listener.maxReconnects, stableMs: o.config.listener.stableMs, holderKind: "daemon",
  }, { ...o.listenerDeps, ...(onAttachmentsStored ? { onAttachmentsStored } : {}), ...(webhook ? webhook.hooks : {}) });
  const control: ListenerControl = { ownedHere: () => listener.ownsListener(), ready: () => listener.isReady(), requestCatchUp: () => listener.requestCatchUp() };

  const ctx = McpModule.createContext({
    db: o.db, config: o.config, log: o.log, connect: () => Promise.resolve(client), listener: control,
    ...(o.downloadPolicy ? { downloadPolicy: o.downloadPolicy } : {}),
    ...(o.sleep ? { sleep: o.sleep } : {}),
  });
  const syncNowDeps = {
    db: o.db, client, log: o.log, pacer: ctx.pacer(client.ownId), delayMs: o.config.pacing.minDelayMs,
    maxPagesPerGroup: o.config.sync.maxPagesPerGroup, ownsListener: true,
  };
  const syncNow = new SyncNowUseCase(syncNowDeps);
  const periodic = o.config.sync.enabled
    ? new PeriodicSyncUseCase(syncNow, o.log, { ...DEFAULT_PERIODIC_SYNC, ...o.periodicSync, intervalMs: o.config.sync.intervalMs, scopes: o.config.sync.scopes })
    : null;
  // the config UI never holds the listener while the daemon runs: it queues phone syncs for this process (ADR-0007 §5)
  const phoneSyncs = new ServePhoneSyncRequestsUseCase(o.db, (since, onPhoneProgress, onRunStarted) => runPhoneSync(new SyncNowUseCase({ ...syncNowDeps, onPhoneProgress, onRunStarted }), since), o.log, {
    ...(o.phoneSyncPollMs ? { pollMs: o.phoneSyncPollMs } : {}),
  });

  const cloudReview = createCloudReview(o, ctx, client, control, listener);

  const uninstall = o.onStop(() => listener.stop("signal"));
  let lost = false;
  try {
    // run() takes the lease synchronously before it returns its promise
    const done = listener.run();
    if (listener.ownsListener()) {
      if (o.config.http.enabled) {
        try {
          http = await McpModule.serveHttp(ctx);
        } catch (err) {
          listener.stop("manual");
          await done.catch(() => null);
          throw err;
        }
      }
      periodic?.start();
      phoneSyncs.start();
      cloudReview?.start();
      webhook?.start();
      o.onReady?.({ http, listener: control });
    }
    const summary = await done;
    lost = summary.stopReason === "duplicate_connection";
    o.onSessionRefresh?.(client);
    return { status: "stopped", summary };
  } catch (err) {
    if (err instanceof ListenerBlockedError) return { status: "blocked", message: err.message };
    throw err;
  } finally {
    uninstall();
    await cloudReview?.stop();
    await phoneSyncs.stop();
    await periodic?.stop();
    // the HTTP MCP closes first: the hold below can last hours, and agents must not keep talking to a
    // daemon whose session is dead (review round 2, nit)
    if (http) await http.close();
    // last batches go out before the process ends (bounded wait); after 3000 the session_lost
    // notification is pushed until it is out (QA D1), unless a stop signal arrives
    if (webhook) {
      if (lost) await holdUntilStopped(o, (hold) => webhook.stop({ hold }));
      else await webhook.stop();
    }
  }
}

export const DaemonModule = { run } as const;
