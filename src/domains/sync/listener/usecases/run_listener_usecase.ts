import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import { PAGE_COMMAND } from "../../../../shared/config/product_name_config.ts";
import { ProcessLivenessAdapter } from "../../../../core/process/process_liveness_adapter.ts";
import {
  CLOSE_DUPLICATE,
  CLOSE_KICKED,
  THREAD_GROUP,
  THREAD_USER,
  type ListenerEventName,
  type ListenerEvents,
  type ZaloClient,
} from "../../../../shared/zalo/zalo_client_model.ts";
import { SaveAccountUseCase } from "../../../identity/account/index.ts";
import { ZaloEventMapper } from "../../../directory/zalo_events/index.ts";
import { MessageMapper, MessageRepository, MessageUndoMapper, ReactionMapper } from "../../../messaging/messages/index.ts";
import { IngestPayloadUseCase, type IngestCounters, type IngestHooks } from "../../ingest/index.ts";
import { LEASE_HEARTBEAT_MS, ListenerLeaseRepository, type ListenerHolder } from "../../listener_leases/index.ts";
import { RUN_HEARTBEAT_MS, SyncRunRepository } from "../../sync_runs/index.ts";
import { SyncStateRepository } from "../../sync_state/index.ts";
import {
  ListenerBlockedError,
  type ListenerHooks,
  type ListenerOptions,
  type ListenerStopReason,
  type ListenerSummary,
} from "../models/listener_summary_model.ts";
import { ReconnectPolicyService } from "../services/reconnect_policy_service.ts";

/** Defaults: reconnect after 5 s, doubling up to 10 min; a connection is healthy after 60 s (listener.stable_seconds). */
const DEFAULT_LISTENER_OPTIONS: ListenerOptions = {
  catchUp: false, reconnectBaseMs: 5_000, reconnectMaxMs: 600_000, stableMs: 60_000, maxReconnects: 20,
  heartbeatMs: RUN_HEARTBEAT_MS, leaseHeartbeatMs: LEASE_HEARTBEAT_MS, holderKind: "listen",
};

/** "5s", "2 phút": a reconnect delay as the log prints it. */
const human = (ms: number): string => (ms >= 120_000 ? `${Math.round(ms / 60_000)} phút` : `${Math.round(ms / 1000)}s`);

type Timer = ReturnType<typeof setTimeout>;

/**
 * Long-running listener. Every event is written in its own transaction as it arrives.
 * zca-js already retries some close codes itself (start({ retryOnClose: true })); when it
 * emits 'closed' (gave up) we reconnect with exponential backoff and jitter (ReconnectPolicyService),
 * except for 3000 (another Zalo Web session opened), where reconnecting would just fight the owner's
 * own browser session.
 *
 * A connection only counts as working once it stayed up `stableMs`; a connect that Zalo closes sooner
 * is one more failure, so the backoff keeps growing instead of starting over at every `connected`.
 * Code 3003 (`KICKOUT_BY_WORKER`), or 3 connections closed with 1006 within 5 s of opening inside 2 min,
 * mean another client holds the account's single web listener: a `listener_kicked` incident is reported
 * once and the listener keeps retrying (slowly, without the max_reconnects limit) until a connection is
 * stable again, or until max_reconnects closes in a row never reached `connected` (then the session may be
 * dead: the spell ends and the normal limit, gave_up and exit 3, applies).
 */
export class RunListenerUseCase {
  private readonly client: ZaloClient;
  private readonly log: Logger;
  private readonly opts: ListenerOptions;
  private readonly messages: MessageRepository;
  private readonly state: SyncStateRepository;
  private readonly runs: SyncRunRepository;
  private readonly ingestor: IngestPayloadUseCase;
  private readonly accountId: number;
  private readonly handlers: Array<[ListenerEventName, (...args: never[]) => void]> = [];
  private readonly schedule: (fn: () => void, ms: number) => Timer;
  private stopping = false;
  private reconnectTimer: Timer | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private leaseTimer: ReturnType<typeof setInterval> | null = null;
  private readonly leases: ListenerLeaseRepository;
  private readonly holder: ListenerHolder;
  private holdsLease = false;
  /** websocket connected and its cipher key received (between 'cipher_key' and 'disconnected'/'closed') */
  private ready = false;
  /** when the current connection got its cipher key (catch-up is asked then); null while not ready */
  private readyAt: number | null = null;
  private readonly isAlive: (pid: number) => boolean;
  /** closes since the last connection that stayed up `stableMs`; drives the limit and the backoff */
  private consecutiveFailures = 0;
  /** when Zalo refused recent connects (1006 right after opening; ReconnectPolicyService.isRefusedConnect) */
  private refusedAt: number[] = [];
  /** 'closed' events in a row with no 'connected' since the previous one */
  private closesWithoutConnect = 0;
  private connectedSinceClose = false;
  /** another client holds the listener (3003 or immediate drops); ends with a stable connection */
  private kicked = false;
  /** when the current connection opened; null while disconnected */
  private connectedAt: number | null = null;
  /** the current connection already counted as stable (markStable runs once per connection) */
  private isStable = false;
  private stableTimer: Timer | null = null;
  private readonly now: () => number;
  private readonly random: () => number;
  /** Stays attached after detach(): a zca-js retry timer can still reconnect after stop(). */
  private readonly guard = () => {
    if (!this.stopping) return;
    this.log.warn("Listener kết nối lại sau khi đã dừng; đóng lại.");
    try {
      this.client.listener.stop();
    } catch (err) {
      this.log.warn(`listener.stop(): ${(err as Error).message}`);
    }
  };
  private readonly hooks: ListenerHooks;
  private resolveDone: ((reason: ListenerStopReason) => void) | null = null;
  private runId = 0;
  /** totals over the whole run (reconnects is not reset; see consecutiveFailures) */
  readonly stats = { connects: 0, reconnects: 0, handlerErrors: 0 };

  constructor(db: Db, client: ZaloClient, log: Logger, opts: Partial<ListenerOptions> = {},
    deps: {
      now?: () => number; schedule?: (fn: () => void, ms: number) => Timer; isAlive?: (pid: number) => boolean; hostname?: string;
      /** jitter source in [0, 1) */
      random?: () => number;
    } & IngestHooks & ListenerHooks = {}) {
    this.client = client;
    this.isAlive = deps.isAlive ?? ProcessLivenessAdapter.isPidAlive;
    this.log = log;
    this.opts = { ...DEFAULT_LISTENER_OPTIONS, ...opts };
    const now = deps.now ?? Date.now;
    this.now = now;
    this.random = deps.random ?? Math.random;
    this.schedule = deps.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.messages = new MessageRepository(db, now);
    this.state = new SyncStateRepository(db, now);
    this.runs = new SyncRunRepository(db, now);
    this.accountId = new SaveAccountUseCase(db, now).ensureAccount(client.ownId);
    this.ingestor = new IngestPayloadUseCase(db, this.accountId, now, {
      ...(deps.onAttachmentsStored ? { onAttachmentsStored: deps.onAttachmentsStored } : {}),
      ...(deps.onNewMessages ? { onNewMessages: deps.onNewMessages } : {}),
    });
    this.hooks = {
      ...(deps.onConnected ? { onConnected: deps.onConnected } : {}),
      ...(deps.onListenerStable ? { onListenerStable: deps.onListenerStable } : {}),
      ...(deps.onSessionLost ? { onSessionLost: deps.onSessionLost } : {}),
    };
    this.leases = new ListenerLeaseRepository(db, { now, isAlive: this.isAlive, ...(deps.hostname ? { hostname: deps.hostname } : {}) });
    this.holder = this.leases.newHolder(this.opts.holderKind);
  }

  /** Lease refresh from a timer; losing the lease (taken over while we were stale) stops this listener. */
  private beatLease(): void {
    try {
      if (this.leases.heartbeat(this.accountId, this.holder.holderId)) return;
      this.holdsLease = false;
      this.log.error("Một tiến trình khác đã nhận quyền giữ listener (lease) khi tiến trình này không gửi heartbeat kịp; dừng để không mở hai kết nối.");
      this.finish("lease_lost");
    } catch (err) {
      this.log.warn(`Không ghi được heartbeat của lease (sẽ thử lại): ${(err as Error).message}`);
    }
  }

  get counters(): IngestCounters {
    return this.ingestor.counters;
  }

  private on<K extends ListenerEventName>(event: K, fn: (...args: ListenerEvents[K]) => void): void {
    const safe = (...args: ListenerEvents[K]) => {
      try {
        fn(...args);
      } catch (err) {
        this.stats.handlerErrors++;
        this.log.error(`Lỗi xử lý sự kiện ${event}: ${(err as Error).message}`);
      }
    };
    this.client.listener.on(event, safe);
    this.handlers.push([event, safe as (...args: never[]) => void]);
  }

  /**
   * Heartbeat from a timer: a failure (e.g. SQLITE_BUSY while another process holds the write
   * lock longer than busy_timeout) must not become an uncaught exception that kills listen.
   */
  private beat(): void {
    try {
      this.runs.heartbeat(this.runId);
    } catch (err) {
      this.log.warn(`Không ghi được heartbeat (sẽ thử lại): ${(err as Error).message}`);
    }
  }

  /**
   * Starts listening; the promise resolves when the listener stops for good. Rejects with
   * ListenerBlockedError, before connecting anything, while another process owns the account's
   * single web listener: a live `sync --phone-sync` run, or the holder of the listener lease
   * (`listen`, `daemon`, phone sync).
   */
  run(): Promise<ListenerSummary> {
    const phoneSync = this.runs.activePhoneSyncRun(this.accountId, this.isAlive);
    if (phoneSync) {
      return Promise.reject(new ListenerBlockedError(
        `Không thể chạy \`listen\` khi \`sync --phone-sync\` đang chạy (pid ${phoneSync.pid ?? "?"}): Zalo chỉ cho một listener web mỗi `
        + "tài khoản và sẽ ngắt một bên (code 3000). Chờ sync xong rồi chạy lại listen."));
    }
    const lease = this.leases.acquire(this.accountId, this.holder);
    if (!lease.acquired) {
      return Promise.reject(new ListenerBlockedError(
        `Listener của tài khoản đang do tiến trình khác giữ (${lease.owner.holderKind}, pid ${lease.owner.pid} trên ${lease.owner.hostname}): `
        + "Zalo chỉ cho một listener web mỗi tài khoản. Dùng tiến trình đó, hoặc dừng nó rồi chạy lại."));
    }
    this.holdsLease = true;
    if (lease.tookOverFrom) this.log.warn(`Nhận lại lease listener từ tiến trình đã dừng/không còn heartbeat (${lease.tookOverFrom.holderKind}, pid ${lease.tookOverFrom.pid})`);
    this.leaseTimer = setInterval(() => this.beatLease(), this.opts.leaseHeartbeatMs);
    this.leaseTimer.unref();
    this.runId = this.runs.startRun(this.accountId, "listen");
    this.heartbeatTimer = setInterval(() => this.beat(), this.opts.heartbeatMs);
    this.heartbeatTimer.unref();
    this.client.listener.on("connected", this.guard);
    const done = new Promise<ListenerStopReason>((resolve) => { this.resolveDone = resolve; });

    this.on("connected", () => {
      this.stats.connects++;
      this.connectedAt = this.now();
      this.isStable = false;
      this.connectedSinceClose = true;
      this.log.info("Listener đã kết nối");
      this.state.set(this.accountId, "listen", { status: "running", checkpoint: { connectedAt: Date.now() } });
      this.clearStableTimer();
      this.stableTimer = this.schedule(() => {
        this.stableTimer = null;
        this.markStable();
      }, this.opts.stableMs);
      this.hooks.onConnected?.();
    });
    // the 510/511 answers to a catch-up request are encrypted with this key: ask only once it is here
    this.on("cipher_key", () => {
      this.ready = true;
      this.readyAt = this.now();
      if (this.opts.catchUp) this.askForNewerMessages();
    });
    this.on("disconnected", (code, reason) => {
      this.ready = false;
      this.readyAt = null;
      this.onDisconnected(code, reason);
    });
    this.on("closed", (code) => {
      this.ready = false;
      this.readyAt = null;
      this.onClosed(code);
    });
    this.on("error", (err) => this.log.warn("Listener báo lỗi", err));

    this.on("message", (msg) => this.ingestor.message(MessageMapper.fromZaloMessage(msg, "listen", this.client.ownId)));
    this.on("old_messages", (msgs) => {
      this.ingestor.messagesBatch(msgs.map((m) => MessageMapper.fromZaloMessage(m, "old_messages", this.client.ownId)));
      this.log.info(`Nhận ${msgs.length} tin cũ (catch-up)`);
    });
    this.on("reaction", (r) => this.ingestor.reactions(ReactionMapper.fromZaloReaction(r)));
    this.on("old_reactions", (list) => this.ingestor.reactions(list.flatMap(ReactionMapper.fromZaloReaction)));
    this.on("undo", (u) => this.ingestor.undo(MessageUndoMapper.fromZaloUndo(u)));
    this.on("group_event", (e) => this.ingestor.zaloEvent(ZaloEventMapper.fromGroupEvent(e)));
    this.on("friend_event", (e) => this.ingestor.zaloEvent(ZaloEventMapper.fromFriendEvent(e)));

    this.client.listener.start({ retryOnClose: true });
    this.log.info("Đang lắng nghe sự kiện mới (Ctrl+C để dừng)…");

    return done.then((reason) => {
      this.detach();
      this.releaseLease();
      const summary: ListenerSummary = { accountId: this.accountId, stopReason: reason, ...this.stats, ingest: { ...this.counters } };
      const ok = reason === "signal" || reason === "manual";
      this.state.set(this.accountId, "listen", { status: ok ? "done" : "error", error: ok ? null : reason });
      this.runs.finishRun(this.runId, ok ? "stopped" : "error", summary, ok ? null : reason);
      return summary;
    });
  }

  /** Run a lifecycle hook; a throwing hook is logged and counted, never reaches the listener. */
  private callHook(what: string, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.stats.handlerErrors++;
      this.log.error(`Lỗi xử lý ${what}: ${(err as Error).message}`);
    }
  }

  private clearStableTimer(): void {
    if (this.stableTimer) clearTimeout(this.stableTimer);
    this.stableTimer = null;
  }

  /** The connection stayed up `stableMs`: failures and backoff start over, and a kicked spell ends. */
  private markStable(): void {
    if (this.stopping || this.connectedAt === null || this.isStable) return;
    this.isStable = true;
    if (this.kicked) {
      this.log.info("Listener đã ổn định trở lại: phiên Zalo khác đã nhả listener; hết sự cố listener_kicked.");
    } else if (this.consecutiveFailures > 0) {
      this.log.info(`Listener ổn định sau ${this.consecutiveFailures} lần kết nối lại; đếm lại từ đầu.`);
    }
    this.consecutiveFailures = 0;
    this.refusedAt = [];
    this.kicked = false;
    this.callHook("listener ổn định", () => this.hooks.onListenerStable?.());
  }

  /** Every socket close, including those zca-js retries by itself: classify how long the connection lasted. */
  private onDisconnected(code: number, reason: string): void {
    const upMs = this.connectedAt === null ? null : this.now() - this.connectedAt;
    // the stable timer may not have run yet (a busy event loop, a sleeping Mac): the elapsed time decides
    if (ReconnectPolicyService.wasStable(upMs, this.opts.stableMs)) this.markStable();
    this.connectedAt = null;
    this.clearStableTimer();
    // status reads "connected" from here (QA F4): a real listener event, not the session file
    this.state.set(this.accountId, "listen", { status: "running", checkpoint: { connectedAt: null, disconnectedAt: Date.now() } });
    if (this.stopping) return;
    this.log.warn(`Listener mất kết nối (code ${code}${reason ? `: ${reason}` : ""})`);
    if (ReconnectPolicyService.isRefusedConnect(upMs, code)) this.refusedAt = ReconnectPolicyService.recordRefusedConnect(this.refusedAt, this.now());
    else if (upMs !== null) this.refusedAt = []; // a connection that worked a while, or another close code: network trouble
    if (code === CLOSE_KICKED) this.enterKicked(`code 3003${reason ? `: ${reason}` : ""}`);
    else if (ReconnectPolicyService.looksKicked(this.refusedAt)) {
      this.enterKicked(`${this.refusedAt.length} lần trong 2 phút Zalo đóng kết nối ngay sau khi mở (code ${code})`);
    }
  }

  /**
   * Another Zalo Web / client holds the account's single web listener. Said once per spell (log and
   * `listener_kicked` incident); the listener keeps retrying with the capped backoff, without limit.
   */
  private enterKicked(detail: string): void {
    if (this.kicked) return;
    this.kicked = true;
    this.log.error(`Listener bị một phiên Zalo khác chiếm (${detail}). Mỗi tài khoản chỉ có một listener web; thường là Zalo Web `
      + "(chat.zalo.me) đang mở ở trình duyệt khác. Đóng phiên Zalo Web đó của tài khoản này: listener tự thử lại, thưa dần tới "
      + `${human(this.opts.reconnectMaxMs)} một lần, và tự chạy lại khi phiên kia đóng, không cần khởi động lại. Phiên đăng nhập vẫn dùng được `
      + `(đồng bộ định kỳ vẫn chạy); chỉ khi đóng rồi mà vẫn lỗi lâu mới cần đăng nhập lại trên trang cấu hình (${PAGE_COMMAND})`);
    this.callHook("listener bị chiếm", () => this.hooks.onSessionLost?.("listener_kicked"));
  }

  /**
   * A kicked spell whose reconnects stopped reaching `connected` at all: no longer the other Zalo Web (that one
   * lets the socket open, then closes it). The session may be dead, so the normal limit applies again and
   * gave_up (exit 3) lets launchd log in again, where a dead session becomes exit 2 and a login_failed incident.
   */
  private leaveKicked(): void {
    this.kicked = false;
    this.refusedAt = [];
    this.log.warn(`Listener ${this.closesWithoutConnect} lần liền không mở được kết nối: không còn coi là bị phiên khác chiếm; `
      + `áp lại giới hạn ${this.opts.maxReconnects} lần kết nối lại.`);
  }

  private onClosed(code: number): void {
    if (this.stopping) return;
    if (code === CLOSE_DUPLICATE) {
      this.log.error("Zalo Web đang mở ở nơi khác (code 3000): mỗi tài khoản chỉ có một listener web. Đóng tab Zalo Web rồi chạy lại.");
      this.callHook("mất phiên", () => this.hooks.onSessionLost?.("duplicate_connection"));
      this.finish("duplicate_connection");
      return;
    }
    this.closesWithoutConnect = this.connectedSinceClose ? 0 : this.closesWithoutConnect + 1;
    this.connectedSinceClose = false;
    if (code === CLOSE_KICKED) this.enterKicked("code 3003");
    if (this.kicked && this.closesWithoutConnect >= this.opts.maxReconnects) this.leaveKicked();
    if (!this.kicked && this.consecutiveFailures >= this.opts.maxReconnects) {
      this.log.error(`Đã thử kết nối lại ${this.consecutiveFailures} lần liên tiếp không thành công, dừng.`);
      this.finish("gave_up");
      return;
    }
    this.consecutiveFailures++;
    this.stats.reconnects++;
    const delay = ReconnectPolicyService.delayMs(this.consecutiveFailures, { baseMs: this.opts.reconnectBaseMs, maxMs: this.opts.reconnectMaxMs }, this.random());
    this.log.warn(`Listener đóng (code ${code}); kết nối lại sau ${human(delay)} `
      + (this.kicked ? `(lần ${this.consecutiveFailures}; listener đang bị phiên khác giữ, thử tiếp không giới hạn)` : `(lần ${this.consecutiveFailures}/${this.opts.maxReconnects})`));
    this.reconnectTimer = this.schedule(() => {
      this.reconnectTimer = null;
      if (this.stopping) return;
      try {
        this.client.listener.start({ retryOnClose: true });
      } catch (err) {
        this.log.warn(`Kết nối lại thất bại: ${(err as Error).message}`);
        this.onClosed(code);
      }
    }, delay);
  }

  private askForNewerMessages(): void {
    this.client.listener.requestOldMessages(THREAD_USER, this.messages.latestMsgId(this.accountId, "user"));
    this.client.listener.requestOldMessages(THREAD_GROUP, this.messages.latestMsgId(this.accountId, "group"));
  }

  /** This instance holds the listener lease and has not been stopped (the daemon's MCP tools ask this). */
  ownsListener(): boolean {
    return this.holdsLease && !this.stopping;
  }

  /** Owned here, connected and holding its cipher key: uploads and catch-up can complete over it. */
  isReady(): boolean {
    return this.ownsListener() && this.ready;
  }

  /** How long the current connection has been ready (it asked for what it missed then), by this listener's clock; null while not ready. */
  readyForMs(): number | null {
    return this.isReady() && this.readyAt !== null ? this.now() - this.readyAt : null;
  }

  /** Ask the server for messages newer than the newest stored ones (MCP catch_up_messages). false when not ready. */
  requestCatchUp(): boolean {
    if (!this.isReady()) return false;
    this.askForNewerMessages();
    return true;
  }

  /** Graceful stop (SIGINT/SIGTERM or programmatic). Safe to call more than once. */
  stop(reason: ListenerStopReason = "manual"): void {
    if (this.stopping) return;
    this.log.info("Đang dừng listener…");
    this.finish(reason);
  }

  private releaseLease(): void {
    if (!this.holdsLease) return;
    this.holdsLease = false;
    try {
      this.leases.release(this.accountId, this.holder.holderId);
    } catch (err) {
      this.log.warn(`Không trả được lease listener (sẽ hết hạn sau ít phút): ${(err as Error).message}`);
    }
  }

  private finish(reason: ListenerStopReason): void {
    this.stopping = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.clearStableTimer();
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    if (this.leaseTimer) clearInterval(this.leaseTimer);
    this.leaseTimer = null;
    try {
      this.client.listener.stop();
    } catch (err) {
      this.log.warn(`listener.stop(): ${(err as Error).message}`);
    }
    this.resolveDone?.(reason);
    this.resolveDone = null;
  }

  private detach(): void {
    for (const [event, fn] of this.handlers) this.client.listener.off(event, fn as never);
    this.handlers.length = 0;
  }
}
