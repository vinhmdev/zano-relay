import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import { SecretRedactionService } from "../../../../core/logging/secret_redaction_service.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import type { SessionLostReason } from "../../../identity/session/index.ts";
import { ConversationRepository } from "../../../messaging/conversations/index.ts";
import { GetSendPolicyUseCase, SendPolicyRuleService } from "../../../messaging/send_policies/index.ts";
import type { NewMessage } from "../../../sync/ingest/index.ts";
import { NotificationBatchRepository } from "../adapters/notification_batch_repository.ts";
import { WebhookDeliveryRepository } from "../adapters/webhook_delivery_repository.ts";
import { WebhookHttpAdapter, type FetchLike, type WebhookHttpResult } from "../adapters/webhook_http_adapter.ts";
import type { WebhookDelivery } from "../models/webhook_delivery_model.ts";
import { DeliveryPolicyService } from "../services/delivery_policy_service.ts";
import type { NotifySettings } from "../models/notify_settings_model.ts";
import { NotificationRuleService } from "../services/notification_rule_service.ts";
import { RecordNewMessagesUseCase } from "./record_new_messages_usecase.ts";
import { ReportSessionLostUseCase } from "./report_session_lost_usecase.ts";

/** How often the delivery loop looks for due batches and deliveries. */
const POLL_MS = 1_000;
/** Deliveries attempted per loop pass at most (the rest wait for the next pass). */
const MAX_PER_PASS = 20;
/** A claimed row stays invisible to other passes for its request timeout plus this margin. */
const CLAIM_MARGIN_MS = 5_000;
/**
 * Wall-clock budget for the last deliveries when the process stops, and for a session_lost
 * notification at startup. Every POST in it is shortened to fit, so stop() never outlives it by
 * more than a moment (launchd sends SIGKILL after its exit timeout).
 */
const WEBHOOK_DRAIN_MS = 5_000;
/**
 * Pauses between quick attempts of a session_lost notification inside that budget (the normal
 * backoff would put its second attempt past the budget): attempts at about 0, 0.5, 1.5 and 3.5 s.
 */
const SESSION_LOST_QUICK_RETRY_MS = [500, 1_000, 2_000] as const;
/** Less wall-clock budget than this left: no new attempt (it could only time out). */
const MIN_ATTEMPT_MS = 100;
/** While held for a session_lost notification, the longest single wait before looking again. */
const HOLD_MAX_WAIT_MS = 60_000;
/** Delivered, failed and cancelled rows are kept this long for `webhook status`, then deleted. */
const RETENTION_MS = 30 * 86_400_000;
const PRUNE_EVERY_MS = 3_600_000;

export interface WebhookRunDeps {
  now?: () => number;
  /** test seam: replaces global fetch */
  fetch?: FetchLike;
  /** jitter source in [0, 1) */
  random?: () => number;
  pollMs?: number;
  /** test seam: waits between session_lost attempts (resolves early when `signal` aborts) */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** What the listener calls (synchronously; none of these ever throws). */
export interface WebhookListenerHooks {
  onNewMessages: (messages: NewMessage[]) => void;
  onConnected: () => void;
  onListenerStable: () => void;
  onSessionLost: (reason: SessionLostReason) => void;
}

/** How a session_lost notification is pushed out before the process ends. */
export interface SessionLostDeliveryOptions {
  /** wall-clock budget for the quick attempts (default 5 s) */
  drainMs?: number;
  /**
   * When given and the notification is still undelivered after the budget, keep the process here and
   * retry only that notification (normal backoff) until it is delivered, failed (max attempts or age),
   * cancelled (the incident closed elsewhere) or this signal aborts (SIGTERM). Nothing logs in meanwhile.
   */
  hold?: AbortSignal;
}


const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> => delay(ms, undefined, signal ? { signal } : {}).catch(() => undefined);

/** "0,5s", "2s", "32s": a delay as the log lines print it (tenths below 10 s, Vietnamese decimal comma). */
const seconds = (ms: number): string => `${String(ms < 10_000 ? Math.round(ms / 100) / 10 : Math.round(ms / 1000)).replace(".", ",")}s`;

/** A failed attempt whose "retry in …" note is left to the caller (the quick session_lost attempts). */
interface DeferredRetryLog {
  /** the warning without its retry note */
  text: string;
}

/**
 * The webhook in the listener owner (daemon or `listen`): the hooks the listener calls, and the
 * delivery loop. Ingest only records new messages into batches; this loop turns due batches into
 * deliveries and POSTs them, one at a time, off the listener's event path. Only the process that owns
 * the listener runs the loop; stdio MCP processes never do (ADR-0004).
 *
 * The loop runs once `start()` was called (this process owns the listener) **and** the listener has
 * connected at least once: the connect closes any open session incident first, so the
 * session_lost notification of an incident that is already over is cancelled, never sent (QA D2).
 */
export class RunWebhookUseCase {
  private readonly db: Db;
  private readonly settings: NotifySettings & { webhookUrl: string };
  /** the instance name every notification carries (ADR-0005) */
  private readonly instance: string;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly fetch: FetchLike | undefined;
  private readonly random: () => number;
  private readonly pollMs: number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly batches: NotificationBatchRepository;
  private readonly deliveries: WebhookDeliveryRepository;
  private readonly conversations: ConversationRepository;
  private readonly recorder: RecordNewMessagesUseCase;
  private readonly sessions: ReportSessionLostUseCase;
  /** start() was called: this process owns the listener */
  private started = false;
  /** the listener reported connected at least once */
  private connected = false;
  private loop: Promise<void> | null = null;
  private loopStop: AbortController | null = null;
  private pass: Promise<void> | null = null;
  private lastPruneAt = 0;
  readonly hooks: WebhookListenerHooks;

  /** null when `notify.webhook_url` is empty (the webhook is off). `instance`: the name notifications carry. */
  static create(db: Db, settings: NotifySettings, instance: string, log: Logger, deps: WebhookRunDeps = {}): RunWebhookUseCase | null {
    const url = settings.webhookUrl;
    if (!url) return null;
    return new RunWebhookUseCase(db, { ...settings, webhookUrl: url }, instance, log, deps);
  }

  private constructor(db: Db, settings: NotifySettings & { webhookUrl: string }, instance: string, log: Logger, deps: WebhookRunDeps) {
    this.db = db;
    this.settings = settings;
    this.instance = instance;
    this.log = log;
    this.now = deps.now ?? Date.now;
    this.fetch = deps.fetch;
    this.random = deps.random ?? Math.random;
    this.pollMs = deps.pollMs ?? POLL_MS;
    this.sleep = deps.sleep ?? defaultSleep;
    this.batches = new NotificationBatchRepository(db, this.now);
    this.deliveries = new WebhookDeliveryRepository(db, this.now);
    this.conversations = new ConversationRepository(db, this.now);
    this.recorder = new RecordNewMessagesUseCase(db, settings, this.now);
    this.sessions = new ReportSessionLostUseCase(db, this.now);
    this.hooks = {
      onNewMessages: (messages) => this.guard("ghi tin mới vào hàng chờ", () => {
        const n = this.recorder.execute(messages);
        if (n > 0) this.log.debug(`Webhook: ${n} tin mới vào hàng chờ`);
      }),
      // a connect proves the session works, not that Zalo lets the listener stay: listener_kicked waits for stable
      onConnected: () => this.guard("đóng sự cố mất phiên", () => {
        for (const i of this.sessions.resolve("connected")) this.log.info(`Phiên Zalo hoạt động lại: đóng sự cố mất phiên #${i.id} (${i.reason}).`);
        this.connected = true;
        if (this.started) this.beginLoop();
      }),
      onListenerStable: () => this.guard("đóng sự cố listener bị chiếm", () => {
        for (const i of this.sessions.resolve("stable")) this.log.info(`Listener ổn định trở lại: đóng sự cố #${i.id} (${i.reason}).`);
      }),
      onSessionLost: (reason) => this.guard("báo mất phiên", () => this.openIncident(reason)),
    };
  }

  /** Never let a webhook problem reach the listener: log it and carry on. */
  private guard(what: string, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.log.warn(`Webhook: không ${what}: ${(err as Error).message}`);
    }
  }

  /**
   * A real loss logs "Mất phiên Zalo" (ERROR) every time it is seen. A soft reason (the session still works,
   * the daemon keeps retrying) is said once per incident and never as a lost session: `listener_kicked` was
   * already logged as an ERROR by the listener, so only the queued line here; `login_unavailable` gets its one
   * ERROR here.
   */
  private openIncident(reason: SessionLostReason): void {
    const opened = this.sessions.open(reason);
    if (!NotificationRuleService.isSoftReason(reason)) {
      this.log.error(`Mất phiên Zalo (${reason}). ${NotificationRuleService.sessionLostAdvice(reason, this.instance)}`);
    } else if (opened && reason !== "listener_kicked") {
      this.log.error(`Sự cố ${reason}: phiên đăng nhập chưa chắc đã mất, daemon vẫn tự thử lại. ${NotificationRuleService.sessionLostAdvice(reason, this.instance)}`);
    }
    if (opened) this.log.info(`Webhook: đã xếp hàng zalo.session_lost (${reason}, sự cố #${opened.id}).`);
    else this.log.info("Webhook: sự cố đang mở đã được báo; không báo lại.");
  }

  /**
   * A session loss seen outside the listener (the login at startup failed): open the incident (or
   * keep the open one), then push **only** its session_lost notification: a few quick attempts within
   * `drainMs`, then, with `hold`, keep retrying it (see SessionLostDeliveryOptions). This process does
   * not own the listener, so it never sends anything else (ADR-0004 §6).
   */
  async reportSessionLost(reason: SessionLostReason, opts: SessionLostDeliveryOptions = {}): Promise<void> {
    this.guard("báo mất phiên", () => this.openIncident(reason));
    try {
      await this.pushSessionLost(opts, true);
    } catch (err) {
      this.log.warn(`Webhook: ${(err as Error).message}`);
    }
  }

  /** Mark this process as the listener owner; the loop begins at the listener's first connect. */
  start(): void {
    this.started = true;
    if (this.connected) this.beginLoop();
  }

  private beginLoop(): void {
    if (this.loop) return;
    const stop = new AbortController();
    this.loopStop = stop;
    this.log.info(`Webhook bật: ${SecretRedactionService.maskUrl(this.settings.webhookUrl)}, gom tin ${this.settings.debounceMs / 1000}s `
      + `(tối đa ${this.settings.maxWaitMs / 1000}s), ${this.settings.conversations === "all" ? "mọi hội thoại" : `${this.settings.conversations.length} hội thoại`}.`);
    this.loop = (async () => {
      while (!stop.signal.aborted) {
        await this.tick(stop.signal);
        await delay(this.pollMs, undefined, { signal: stop.signal }).catch(() => undefined);
      }
    })();
  }

  /**
   * Stop the loop at once (a POST in flight is aborted and its attempt given back), then, if this
   * process owned the listener: turn every open batch into a delivery, push the open incident's
   * session_lost notification first, and deliver what is due, all within `drainMs` of wall-clock time.
   * With `opts.hold` (the listener ended with 3000/3003), an undelivered session_lost keeps the
   * process here as described in SessionLostDeliveryOptions. A process that never owned the listener
   * delivers nothing here.
   */
  async stop(opts: SessionLostDeliveryOptions = {}): Promise<void> {
    const owned = this.started;
    this.started = false;
    this.loopStop?.abort();
    await this.loop;
    this.loop = null;
    this.loopStop = null;
    await this.pass;
    if (!owned) return;
    const deadline = performance.now() + (opts.drainMs ?? WEBHOOK_DRAIN_MS);
    try {
      this.flushBatches(true);
      await this.pushSessionLost({ ...opts, drainMs: deadline - performance.now() }, false);
      await this.deliverDue(deadline, opts.hold);
      if (opts.hold) await this.pushSessionLost({ hold: opts.hold, drainMs: 0 }, true);
    } catch (err) {
      this.log.warn(`Webhook: ${(err as Error).message}`);
    }
  }

  /** One pass: due batches → deliveries, retention, then the due deliveries. Passes never overlap. */
  tick(signal?: AbortSignal): Promise<void> {
    this.pass ??= (async () => {
      try {
        this.flushBatches(false);
        this.prune();
        await this.deliverDue(null, signal);
      } catch (err) {
        this.log.warn(`Webhook: ${(err as Error).message}`);
      }
    })().finally(() => {
      this.pass = null;
    });
    return this.pass;
  }

  /**
   * The open incident's session_lost notification: quick attempts within `drainMs` (ignoring the
   * backoff), then, if `holdAfter` and `hold` is given, retries with the normal backoff until it is
   * no longer pending or `hold` aborts.
   */
  private async pushSessionLost(opts: SessionLostDeliveryOptions, holdAfter: boolean): Promise<void> {
    let found: string | null = null;
    this.guard("đọc sự cố mất phiên", () => { found = this.sessions.currentDeliveryId(); });
    const id = found as string | null;
    if (id === null) return;
    const deadline = performance.now() + Math.max(0, opts.drainMs ?? WEBHOOK_DRAIN_MS);
    for (let i = 0; ; i++) {
      const left = deadline - performance.now();
      if (left < MIN_ATTEMPT_MS || opts.hold?.aborted || !this.isPending(id)) break;
      const failed = await this.attempt(id, Math.max(1, Math.ceil(Math.min(this.settings.timeoutMs, left))), true, opts.hold);
      const pause = SESSION_LOST_QUICK_RETRY_MS[i];
      const again = pause !== undefined && !opts.hold?.aborted && this.isPending(id) && performance.now() + pause < deadline;
      // the log says when the next attempt really happens: a quick one, or the normal backoff (review N1)
      if (failed) this.log.warn(`${failed.text}; ${again ? `thử lại nhanh sau ${seconds(pause)}` : this.scheduledRetryNote(id)}`);
      if (!again) break;
      await this.sleep(pause, opts.hold);
    }
    if (holdAfter && opts.hold) await this.holdFor(id, opts.hold);
  }

  /** Keep retrying one notification with the normal backoff; nothing else runs meanwhile. */
  private async holdFor(deliveryId: string, signal: AbortSignal): Promise<void> {
    if (!this.isPending(deliveryId) || signal.aborted) return;
    this.log.warn(`Webhook: chưa gửi được ${deliveryId}. Tiến trình ở lại (không đăng nhập Zalo) để thử gửi tiếp, `
      + `tối đa ${this.settings.maxAgeMs / 3_600_000} giờ hoặc ${this.settings.maxAttempts} lần; dừng bằng SIGTERM / Ctrl+C.`);
    while (!signal.aborted) {
      const row = this.deliveries.getByDeliveryId(deliveryId);
      if (!row || row.status !== "pending") break;
      const wait = row.nextAttemptAt - this.now();
      if (wait > 0) {
        await this.sleep(Math.min(wait, HOLD_MAX_WAIT_MS), signal);
        continue;
      }
      await this.attempt(deliveryId, this.settings.timeoutMs, false, signal);
    }
    const end = this.deliveries.getByDeliveryId(deliveryId);
    if (end && end.status !== "pending") this.log.info(`Webhook: ${deliveryId} kết thúc (${end.status}); tiến trình thoát.`);
  }

  /** "thử lại sau 32s": when the row is due again on its normal backoff. */
  private scheduledRetryNote(deliveryId: string): string {
    const row = this.deliveries.getByDeliveryId(deliveryId);
    return row?.status === "pending" ? `thử lại sau ${seconds(Math.max(0, row.nextAttemptAt - this.now()))}` : `đã ${row?.status ?? "xoá"}`;
  }

  private isPending(deliveryId: string): boolean {
    return this.deliveries.getByDeliveryId(deliveryId)?.status === "pending";
  }

  /** Turn due batches (or all open ones) into deliveries, each in its own transaction. */
  private flushBatches(all: boolean): void {
    const t = this.now();
    for (const open of this.batches.openBatches()) {
      if (!all && !NotificationRuleService.isBatchDue(open, this.settings, t)) continue;
      DatabaseAdapter.transaction(this.db, () => {
        const b = this.batches.getBatch(open.conversationId);
        if (!b || b.pendingCount === 0) return;
        const c = this.conversations.getConversation(b.conversationId);
        // the mode is read again when the batch closes: a conversation blocked or hidden meanwhile sends nothing (ADR-0007 §8.1)
        const policy = c ? new GetSendPolicyUseCase(this.db).execute({ accountId: c.accountId, threadType: c.threadType, zaloThreadId: c.zaloThreadId }) : null;
        if (c && policy && SendPolicyRuleService.isPingable(policy, b.mentionsSelf, false)) {
          const payload = NotificationRuleService.messagesNotification(b, { zaloThreadId: c.zaloThreadId, threadType: c.threadType, name: c.name }, policy, t);
          this.deliveries.enqueue({ payload, accountId: b.accountId, conversationId: b.conversationId });
        }
        this.batches.closeBatch(b.conversationId);
      });
    }
  }

  private prune(): void {
    const t = this.now();
    if (t - this.lastPruneAt < PRUNE_EVERY_MS) return;
    this.lastPruneAt = t;
    const n = this.deliveries.pruneFinished(t - RETENTION_MS);
    if (n > 0) this.log.debug(`Webhook: xoá ${n} lần gửi đã xong quá 30 ngày`);
  }

  /**
   * Whether a pending row may still be sent; if not, close it on the way: too old → failed (logged);
   * a session_lost whose incident is no longer the open one → cancelled (QA D2). Runs in the claim's
   * transaction.
   */
  private admit(row: WebhookDelivery, t: number): boolean {
    if (t - row.createdAt > this.settings.maxAgeMs) {
      const why = `quá ${this.settings.maxAgeMs / 3_600_000} giờ chưa gửi được (${row.attempts} lần thử)${row.lastError ? `; lỗi cuối: ${row.lastError}` : ""}`;
      this.deliveries.markFailed(row.id, null, why);
      this.log.error(`Webhook bỏ ${row.deliveryId}: ${why}`);
      return false;
    }
    if (row.event === "zalo.session_lost" && this.sessions.currentDeliveryId() !== row.deliveryId) {
      this.deliveries.cancelPending(row.deliveryId, "sự cố mất phiên đã đóng trước khi gửi được");
      this.log.info(`Webhook huỷ ${row.deliveryId}: sự cố mất phiên đã đóng.`);
      return false;
    }
    return true;
  }

  /** Claim the next due row, counting the attempt. */
  private claimNext(timeoutMs: number): WebhookDelivery | null {
    return DatabaseAdapter.transaction(this.db, () => {
      for (;;) {
        const row = this.deliveries.nextDue();
        if (!row) return null;
        const t = this.now();
        if (!this.admit(row, t)) continue;
        this.deliveries.claim(row.id, t + timeoutMs + CLAIM_MARGIN_MS);
        return { ...row, attempts: row.attempts + 1 };
      }
    });
  }

  /** Claim one row by delivery_id (due or not when `ignoreSchedule`), counting the attempt. */
  private claimOne(deliveryId: string, timeoutMs: number, ignoreSchedule: boolean): WebhookDelivery | null {
    return DatabaseAdapter.transaction(this.db, () => {
      const row = this.deliveries.getByDeliveryId(deliveryId);
      const t = this.now();
      if (!row || row.status !== "pending" || (!ignoreSchedule && row.nextAttemptAt > t) || !this.admit(row, t)) return null;
      this.deliveries.claim(row.id, t + timeoutMs + CLAIM_MARGIN_MS);
      return { ...row, attempts: row.attempts + 1 };
    });
  }

  /**
   * One attempt at one row. `quick` (the quick session_lost attempts): a failure that will be retried
   * is returned instead of logged, so the caller can print when the next attempt really happens.
   */
  private async attempt(deliveryId: string, timeoutMs: number, quick: boolean, signal?: AbortSignal): Promise<DeferredRetryLog | null> {
    const row = this.claimOne(deliveryId, timeoutMs, quick);
    return row ? this.send(row, timeoutMs, signal, quick) : null;
  }

  /** Due rows, oldest first; `deadline` (performance.now() ms) bounds the pass; `signal` stops it at once. */
  private async deliverDue(deadline: number | null, signal?: AbortSignal): Promise<void> {
    for (let n = 0; n < MAX_PER_PASS; n++) {
      if (signal?.aborted) return;
      const left = deadline === null ? Infinity : deadline - performance.now();
      if (left < MIN_ATTEMPT_MS) return;
      const timeoutMs = Math.max(1, Math.ceil(Math.min(this.settings.timeoutMs, left)));
      const row = this.claimNext(timeoutMs);
      if (!row) return;
      await this.send(row, timeoutMs, signal);
    }
  }

  private async send(row: WebhookDelivery, timeoutMs: number, signal?: AbortSignal, deferRetryLog = false): Promise<DeferredRetryLog | null> {
    const source = { instance: this.instance, account_zalo_uid: this.accountZaloUid(row.accountId) };
    const res = await WebhookHttpAdapter.post(this.settings.webhookUrl, NotificationRuleService.sentBody(row.payloadJson, source), {
      timeoutMs, event: row.event, deliveryId: row.deliveryId, instance: source.instance, accountZaloUid: source.account_zalo_uid,
      ...(this.fetch ? { fetch: this.fetch } : {}), ...(signal ? { signal } : {}),
    });
    return this.settle(row, res, deferRetryLog);
  }

  /** The Zalo uid of the delivery's account (`accounts.zalo_uid`); null when the row names no account. */
  private accountZaloUid(accountId: number | null): string | null {
    if (accountId === null) return null;
    return ListAccountsUseCase.execute(this.db).find((a) => a.id === accountId)?.zaloUid ?? null;
  }

  /** Record the result; returns the retry warning instead of logging it when `deferRetryLog`. */
  private settle(row: WebhookDelivery, res: WebhookHttpResult, deferRetryLog: boolean): DeferredRetryLog | null {
    const httpStatus = res.kind === "response" ? res.httpStatus : null;
    let error: string;
    if (res.kind === "response") {
      const verdict = DeliveryPolicyService.classify(res.httpStatus);
      if (verdict === "delivered") {
        this.deliveries.markDelivered(row.id, res.httpStatus);
        this.log.info(`Webhook đã gửi ${row.deliveryId} (HTTP ${res.httpStatus}, lần ${row.attempts})`);
        return null;
      }
      if (verdict === "permanent") {
        const why = `HTTP ${res.httpStatus}: bên nhận từ chối, không thử lại`;
        this.deliveries.markFailed(row.id, res.httpStatus, why);
        this.log.error(`Webhook bỏ ${row.deliveryId}: ${why}`);
        return null;
      }
      error = `HTTP ${res.httpStatus}`;
    } else if (res.aborted) {
      // the process is stopping: not the receiver's fault, so the attempt does not count
      this.deliveries.release(row.id);
      this.log.debug(`Webhook: dừng giữa lúc gửi ${row.deliveryId}; để lại cho lần sau`);
      return null;
    } else {
      error = res.error;
    }
    if (row.attempts >= this.settings.maxAttempts) {
      const why = `${error}; đã thử ${row.attempts} lần`;
      this.deliveries.markFailed(row.id, httpStatus, why);
      this.log.error(`Webhook bỏ ${row.deliveryId}: ${why}`);
      return null;
    }
    const t = this.now();
    const next = DeliveryPolicyService.nextAttemptAt(t, row.attempts, res.kind === "response" ? res.retryAfter : null, this.random());
    this.deliveries.markRetry(row.id, next, httpStatus, error);
    const text = `Webhook chưa gửi được ${row.deliveryId} (lần ${row.attempts}/${this.settings.maxAttempts}): ${error}`;
    if (deferRetryLog) return { text };
    this.log.warn(`${text}; thử lại sau ${seconds(next - t)}`);
    return null;
  }
}
