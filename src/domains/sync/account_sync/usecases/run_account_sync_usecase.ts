import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import { SecretRedactionService } from "../../../../core/logging/secret_redaction_service.ts";
import { RateLimiterService } from "../../../../core/pacing/rate_limiter_service.ts";
import { RetryService, type Sleep } from "../../../../core/pacing/retry_service.ts";
import { ProcessLivenessAdapter } from "../../../../core/process/process_liveness_adapter.ts";
import { TimeService } from "../../../../core/time/time_service.ts";
import { zaloErrorCode, type GetCloudMessageResponse, type ZaloClient } from "../../../../shared/zalo/zalo_client_model.ts";
import { SaveAccountUseCase } from "../../../identity/account/index.ts";
import { ContactMapper, ContactRepository, type Contact } from "../../../directory/contacts/index.ts";
import { GroupMapper, GroupRepository } from "../../../directory/groups/index.ts";
import { ConversationRepository } from "../../../messaging/conversations/index.ts";
import { MessageMapper, MessageRepository, type Message } from "../../../messaging/messages/index.ts";
import { IngestPayloadUseCase } from "../../ingest/index.ts";
import { LEASE_HEARTBEAT_MS, ListenerLeaseRepository, type ListenerHolder, type ListenerLease } from "../../listener_leases/index.ts";
import { RUN_HEARTBEAT_MS, SyncRunRepository, type SyncRun } from "../../sync_runs/index.ts";
import { SyncStateRepository } from "../../sync_state/index.ts";
import {
  AccountSyncBusyError,
  AccountSyncPhoneSyncBlockedError,
  AccountSyncStoppedError,
  type AccountSyncOptions,
  type AccountSyncSummary,
  type CatchUpCheckpoint,
  type GroupHistoryCheckpoint,
  type HistoryMark,
} from "../models/account_sync_summary_model.ts";
import type { PhoneSyncProgress } from "../models/phone_sync_progress_model.ts";
import { PhoneSyncProgressService } from "../services/phone_sync_progress_service.ts";
import { PhoneSyncReportService } from "../services/phone_sync_report_service.ts";

const { transaction } = DatabaseAdapter;

const DEFAULT_ACCOUNT_SYNC_OPTIONS: AccountSyncOptions = {
  delayMs: 1500,
  retries: 3,
  contacts: true,
  groups: true,
  groupHistory: true,
  maxPagesPerGroup: 20,
  phoneSince: null,
  groupInfoBatch: 20,
  memberBatch: 50,
  heartbeatMs: RUN_HEARTBEAT_MS,
};

/** Test seams and the hooks the config UI uses to follow and stop a run. */
export interface AccountSyncRunDeps {
  sleep?: Sleep;
  now?: () => number;
  isAlive?: (pid: number) => boolean;
  limiter?: Pick<RateLimiterService, "wait">;
  /** stop at the next Zalo call (the run ends `stopped`; checkpoints are kept) */
  signal?: AbortSignal;
  /** the run's `sync_runs` id, as soon as the row exists */
  onRunStarted?: (runId: number) => void;
  /** every change of a phone sync's progress (the config page's request row); also logged as a line (ADR-0009) */
  onPhoneProgress?: (progress: PhoneSyncProgress) => void;
}

/** -69 from getCloudMessage: "stop retry, the server has nothing more to load". */
const CLOUD_STOP = -69;

/**
 * Why a sync cannot start: another one of the account runs. When the background listener (the daemon holding the
 * listener lease) runs it, it is named as such, with what it is doing, never by a bare pid.
 */
function busyMessage(busy: SyncRun, lease: ListenerLease | null): string {
  if (lease?.holderKind === "daemon" && busy.pid === lease.pid) {
    return busy.phoneSync
      ? `Tiến trình nền (listener) đang kéo lịch sử từ điện thoại (lần #${busy.id}); không chạy chồng. Chờ nó xong rồi thử lại.`
      : `Tiến trình nền (listener) đang đồng bộ định kỳ (lần #${busy.id}); không chạy chồng. Chờ nó xong rồi thử lại.`;
  }
  return `Một lượt đồng bộ khác đang chạy (pid ${busy.pid ?? "?"}); không chạy chồng. Thử lại sau.`;
}

/**
 * `sync`: profile → friends → groups + members → group history (getCloudMessage) → optional phone sync.
 * Every Zalo call is paced (≥ delayMs apart) and retried with backoff.
 */
export class RunAccountSyncUseCase {
  private readonly db: Db;
  private readonly client: ZaloClient;
  private readonly log: Logger;
  private readonly opts: AccountSyncOptions;
  private readonly accounts: SaveAccountUseCase;
  private readonly contacts: ContactRepository;
  private readonly groups: GroupRepository;
  private readonly conversations: ConversationRepository;
  private readonly messages: MessageRepository;
  private readonly state: SyncStateRepository;
  private readonly runs: SyncRunRepository;
  private readonly limiter: Pick<RateLimiterService, "wait">;
  private readonly sleep: Sleep;
  private readonly now: () => number;
  private readonly isAlive: (pid: number) => boolean;
  private readonly signal: AbortSignal | null;
  private readonly onRunStarted: ((runId: number) => void) | null;
  private readonly onPhoneProgress: ((progress: PhoneSyncProgress) => void) | null;
  private calls = 0;

  constructor(db: Db, client: ZaloClient, log: Logger, opts: Partial<AccountSyncOptions> = {}, deps: AccountSyncRunDeps = {}) {
    this.isAlive = deps.isAlive ?? ProcessLivenessAdapter.isPidAlive;
    this.signal = deps.signal ?? null;
    this.onRunStarted = deps.onRunStarted ?? null;
    this.onPhoneProgress = deps.onPhoneProgress ?? null;
    this.db = db;
    this.client = client;
    this.log = log;
    this.opts = { ...DEFAULT_ACCOUNT_SYNC_OPTIONS, ...opts };
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? RetryService.realSleep;
    this.accounts = new SaveAccountUseCase(db, this.now);
    this.contacts = new ContactRepository(db, this.now);
    this.groups = new GroupRepository(db, this.now);
    this.conversations = new ConversationRepository(db, this.now);
    this.messages = new MessageRepository(db, this.now);
    this.state = new SyncStateRepository(db, this.now);
    this.runs = new SyncRunRepository(db, this.now);
    // the MCP server passes its process-wide limiter so syncs and sends share one pace
    this.limiter = deps.limiter ?? new RateLimiterService(this.opts.delayMs, this.sleep, this.now);
  }

  /** Every Zalo call goes through here: rate limit + retry with backoff. */
  private async call<T>(label: string, fn: () => Promise<T>): Promise<T> {
    return RetryService.withRetry(async () => {
      this.throwIfStopped();
      await this.limiter.wait();
      this.throwIfStopped();
      this.calls++;
      this.log.debug(`zalo: ${label}`);
      return fn();
    }, {
      retries: this.opts.retries,
      baseDelayMs: Math.max(1000, this.opts.delayMs * 2),
      sleep: this.sleep,
      shouldRetry: (err) => !(err instanceof AccountSyncStoppedError) && zaloErrorCode(err) !== CLOUD_STOP,
      onRetry: (err, attempt, delay) => this.log.warn(`${label} lỗi, thử lại lần ${attempt} sau ${delay}ms`, err),
    });
  }

  private throwIfStopped(): void {
    if (this.signal?.aborted) throw new AccountSyncStoppedError("Đồng bộ đã dừng giữa chừng; lần sau tiếp tục từ điểm đã lưu.");
  }

  /**
   * Phone sync opens a second websocket listener for the same account. Zalo allows one web
   * listener per account and closes the other with 3000, so a running `listen` would stop
   * (and drop messages meanwhile). Refuse up front instead.
   */
  private assertNoActiveListener(): void {
    if (this.opts.phoneSince === null || this.opts.phoneSince === undefined || this.opts.viaOwnListener) return;
    const accountId = this.accounts.accountIdByUid(this.client.ownId);
    if (accountId === null) return;
    const live = this.runs.activeListenRun(accountId, this.isAlive);
    if (live) {
      throw new AccountSyncPhoneSyncBlockedError(
        `Không thể chạy --phone-sync khi \`listen\` đang chạy (pid ${live.pid ?? "?"}): Zalo chỉ cho một listener web mỗi tài khoản `
        + "và sẽ ngắt một bên (code 3000). Dừng listen, chạy sync --phone-sync, rồi bật lại listen.");
    }
  }

  async run(): Promise<AccountSyncSummary> {
    this.assertNoActiveListener();
    const profile = await this.call("fetchAccountInfo", () => this.client.fetchAccountInfo());
    const accountId = transaction(this.db, () => this.accounts.upsertAccount(ContactMapper.fromUser(profile, "self"), true));
    const ingestor = new IngestPayloadUseCase(this.db, accountId, this.now);
    const summary: AccountSyncSummary = {
      accountId, friends: 0, groups: 0, members: 0, groupHistoryPages: 0, phoneConversations: 0, phoneUnresolved: 0,
      phoneConversationsWithoutMessages: 0, phoneTooManyNotStored: false, phoneConversationsReceived: 0, phoneMessagesSkipped: 0, phonePartsFailed: 0, phoneStoppedBecause: null,
      apiCalls: 0, ingest: ingestor.counters, errors: [],
    };
    const phoneSync = this.opts.phoneSince !== null && this.opts.phoneSince !== undefined;
    // phone sync opens its own websocket: take the listener lease first (atomic), so `listen`,
    // the daemon and this run can never hold two sockets for the account at once. The daemon
    // already holds the lease and runs phone sync over its own listener (viaOwnListener).
    const leases = new ListenerLeaseRepository(this.db, { now: this.now, isAlive: this.isAlive });
    let holder: ListenerHolder | null = null;
    if (phoneSync && !this.opts.viaOwnListener) {
      const wanted = leases.newHolder("phone_sync");
      const lease = leases.acquire(accountId, wanted);
      if (!lease.acquired) {
        throw new AccountSyncPhoneSyncBlockedError(
          `Không thể chạy --phone-sync khi listener đang do tiến trình khác giữ (${lease.owner.holderKind}, pid ${lease.owner.pid}): `
          + "Zalo chỉ cho một listener web mỗi tài khoản. Dừng listen/daemon, chạy sync --phone-sync, rồi bật lại.");
      }
      holder = wanted;
    }
    // pid + heartbeat let a concurrent `listen` see that this run (with --phone-sync) is alive,
    // and a second sync (CLI, daemon schedule, MCP sync_now) see that it must not start
    const started = this.runs.startExclusiveSyncRun(accountId, phoneSync ? (this.opts.phoneSince ?? 0) : null, this.isAlive);
    if ("busy" in started) {
      if (holder) leases.release(accountId, holder.holderId);
      throw new AccountSyncBusyError(busyMessage(started.busy, leases.currentLease(accountId)), started.busy);
    }
    const runId = started.runId;
    this.onRunStarted?.(runId);
    const heartbeat = setInterval(() => {
      try {
        this.runs.heartbeat(runId);
      } catch (err) {
        this.log.warn(`Không ghi được heartbeat (sẽ thử lại): ${(err as Error).message}`);
      }
    }, this.opts.heartbeatMs);
    heartbeat.unref();
    // another process took the listener over (our heartbeat went stale): stop the phone sync's
    // listener at once, so the account never has two sockets, and fail the phone sync
    const leaseLost = new AbortController();
    const leaseBeat = holder ? setInterval(() => {
      try {
        if (holder && !leases.heartbeat(accountId, holder.holderId)) {
          if (leaseBeat) clearInterval(leaseBeat);
          this.log.error("Mất quyền giữ listener (tiến trình khác đã nhận); dừng đồng bộ từ điện thoại.");
          leaseLost.abort(new Error("mất quyền giữ listener (lease) giữa chừng"));
        }
      } catch (err) {
        this.log.warn(`Không ghi được heartbeat của lease (sẽ thử lại): ${(err as Error).message}`);
      }
    }, this.opts.leaseHeartbeatMs ?? LEASE_HEARTBEAT_MS) : null;
    leaseBeat?.unref();
    this.state.set(accountId, "profile", { status: "done", itemsDelta: 1 });
    try {
      if (this.opts.contacts) summary.friends = await this.syncFriends(accountId);
      const groupIds = this.opts.groups || this.opts.groupHistory ? await this.syncGroups(accountId, summary) : [];
      if (this.opts.groupHistory) {
        for (const gid of groupIds) {
          try {
            summary.groupHistoryPages += await this.syncGroupHistory(accountId, gid, ingestor);
          } catch (err) {
            if (err instanceof AccountSyncStoppedError) throw err;
            const msg = `group_history:${gid}: ${(err as Error).message}`;
            summary.errors.push(msg);
            this.log.warn(msg);
          }
        }
      }
      if (this.opts.phoneSince !== null && this.opts.phoneSince !== undefined) {
        const stop = this.signal ? AbortSignal.any([leaseLost.signal, this.signal]) : leaseLost.signal;
        await this.syncFromPhone(accountId, this.opts.phoneSince, ingestor, summary, !!this.opts.viaOwnListener, stop);
      }
      summary.apiCalls = this.calls;
      // a pull that went through but skipped messages is done, with the skipped count as its note (the page, the CLI and MCP show it)
      const note = summary.phoneMessagesSkipped > 0 ? PhoneSyncReportService.describeSkipped(summary) : null;
      await this.closeRun(runId, summary.errors.length ? "error" : "done", summary, summary.errors.join("\n") || note);
      return summary;
    } catch (err) {
      summary.apiCalls = this.calls;
      await this.closeRun(runId, err instanceof AccountSyncStoppedError ? "stopped" : "error", summary, (err as Error).message);
      throw err;
    } finally {
      clearInterval(heartbeat);
      if (leaseBeat) clearInterval(leaseBeat);
      if (holder) leases.release(accountId, holder.holderId);
    }
  }

  /**
   * Write the run's end. A database that stays locked is waited for (a few retries with backoff, on top of busy_timeout);
   * if it still cannot be written the failure is logged and does NOT replace the pull's own outcome (its summary, or the
   * error that ended it): the row stays `running` with a stale heartbeat, and the next start closes it as `error`
   * (SyncRunRepository: its process is gone, or its heartbeat is over 5 minutes old), the same as for a killed process.
   */
  private async closeRun(runId: number, status: "done" | "error" | "stopped", summary: AccountSyncSummary, error: string | null): Promise<void> {
    try {
      await RetryService.withRetry(() => Promise.resolve(this.runs.finishRun(runId, status, summary, error)), {
        retries: 4, baseDelayMs: 1000, sleep: this.sleep, shouldRetry: (err) => DatabaseAdapter.isBusyError(err),
        onRetry: (err, attempt) => this.log.warn(`Chưa ghi được kết quả lần chạy #${runId} (${(err as Error).message}), thử lại lần ${attempt}`),
      });
    } catch (err) {
      this.log.error(`Không ghi được kết quả lần chạy #${runId}: ${(err as Error).message}. Dòng giữ trạng thái đang chạy; lần chạy sau sẽ đóng nó là lỗi.`);
    }
  }

  private async syncFriends(accountId: number): Promise<number> {
    this.state.set(accountId, "friends", { status: "running" });
    const friends = await this.call("getAllFriends", () => this.client.getAllFriends());
    transaction(this.db, () => {
      for (const f of friends) {
        const contactId = this.contacts.upsertContact(accountId, ContactMapper.fromUser(f, "friend"));
        this.conversations.ensureConversation(accountId, "user", String(f.userId), { contactId }, null);
      }
      this.contacts.markNonFriends(accountId, friends.map((f) => String(f.userId)));
      this.state.set(accountId, "friends", { status: "done", checkpoint: null, itemsDelta: friends.length });
    });
    this.log.info(`Bạn bè: ${friends.length}`);
    return friends.length;
  }

  /**
   * Groups and members. Resumable: the checkpoint holds the last group id whose batch was stored
   * (ids are processed in sorted order), so an interrupted run continues after it instead of
   * re-fetching everything — and a group joined or left in between cannot shift the position.
   */
  private async syncGroups(accountId: number, summary: AccountSyncSummary): Promise<string[]> {
    const all = (await this.call("getAllGroups", () => this.client.getAllGroupIds())).sort();
    transaction(this.db, () => this.groups.markLeftGroups(accountId, all));
    const ids = this.opts.groupIds ? all.filter((g) => this.opts.groupIds?.includes(g)) : all;
    if (!this.opts.groups) return ids;
    const prev = this.state.get<{ lastGroupId?: string }>(accountId, "groups");
    const after = prev && prev.status !== "done" && typeof prev.checkpoint?.lastGroupId === "string" ? prev.checkpoint.lastGroupId : null;
    const todo = after === null ? ids : ids.filter((g) => g > after);
    if (after !== null) this.log.info(`Tiếp tục đồng bộ nhóm sau nhóm ${after} (còn ${todo.length}/${ids.length})`);
    this.state.set(accountId, "groups", { status: "running", checkpoint: after === null ? null : { lastGroupId: after } });

    for (let start = 0; start < todo.length; start += this.opts.groupInfoBatch) {
      const batch = todo.slice(start, start + this.opts.groupInfoBatch);
      const infos = await this.call(`getGroupInfo(${batch.length})`, () => this.client.getGroupInfo(batch));
      for (const gid of batch) {
        const info = infos[gid];
        if (!info) continue;
        const { group, members } = GroupMapper.fromGroupInfo(info);
        // fetch profiles only for members we have no name for yet (fewer calls)
        const unknown = members.filter((m) => !m.displayName && !this.contacts.hasDisplayName(accountId, m.zaloUid)).map((m) => m.zaloUid);
        const profiles: Record<string, Contact> = {};
        for (let i = 0; i < unknown.length; i += this.opts.memberBatch) {
          const chunk = unknown.slice(i, i + this.opts.memberBatch);
          const res = await this.call(`getGroupMembersInfo(${chunk.length})`, () => this.client.getGroupMembersInfo(chunk));
          for (const p of Object.values(res)) {
            const mapped = ContactMapper.fromGroupMemberProfile(p);
            profiles[mapped.zaloUid] = mapped;
          }
        }
        transaction(this.db, () => {
          const groupId = this.groups.upsertGroup(accountId, group);
          this.conversations.ensureConversation(accountId, "group", gid, { groupId }, null);
          const present: number[] = [];
          for (const m of members) {
            const contactId = this.contacts.upsertContact(accountId, profiles[m.zaloUid] ?? {
              zaloUid: m.zaloUid, displayName: m.displayName, zaloName: m.zaloName, username: null, phoneNumber: null,
              avatarUrl: m.avatarUrl, gender: null, dob: null, sdob: null, statusText: null, globalId: null,
              isFriend: null, isBlocked: null, source: "group_member", raw: undefined,
            });
            this.groups.upsertGroupMember(groupId, contactId, m.role, true);
            present.push(contactId);
          }
          // only trust "missing = left" when the listing is complete
          if (group.totalMember !== null && members.length >= group.totalMember) this.groups.deactivateMissingMembers(groupId, present);
          summary.members += members.length;
        });
        summary.groups++;
      }
      this.state.set(accountId, "groups", { status: "running", checkpoint: { lastGroupId: batch[batch.length - 1] ?? after }, itemsDelta: batch.length });
    }
    this.state.set(accountId, "groups", { status: "done", checkpoint: null });
    this.log.info(`Nhóm: ${summary.groups}, thành viên: ${summary.members}`);
    return ids;
  }

  /**
   * Group history via getCloudMessage (≤50 per page, newest first).
   * Pass 1 (catch-up): walk from the newest page backwards down to `newest`, the newest message
   *   stored by an earlier run. If the page budget runs out first, the walk position is saved as
   *   `catchUp` and the next run resumes it (before starting a new walk), so a burst of more than
   *   maxPagesPerGroup pages between runs never leaves a gap.
   * Pass 2 (backfill): continue the backward walk from the saved checkpoint until Zalo reports no
   *   more (hasMore = 0, an empty page that is filtered or does not move the paging position, or -69).
   * Both passes share maxPagesPerGroup. The checkpoint is saved in the same transaction as the
   * page's messages, so a crash never skips or double-counts a page.
   */
  private async syncGroupHistory(accountId: number, gid: string, ingestor: IngestPayloadUseCase): Promise<number> {
    const scope = `group_history:${gid}`;
    const saved = this.state.get<GroupHistoryCheckpoint>(accountId, scope)?.checkpoint;
    const checkpoint: GroupHistoryCheckpoint = saved
      ? { ...saved, newest: saved.newest ?? null, catchUp: saved.catchUp ?? null }
      : { phase: "backfill", lastMsgId: null, isOld: 0, pages: 0, newest: null, catchUp: null };
    let budget = this.opts.maxPagesPerGroup;
    let pages = 0;
    this.state.set(accountId, scope, { status: "running" });

    const fetchPage = async (lastMsgId: string | null, isOld: number): Promise<GetCloudMessageResponse | null> => {
      try {
        return await this.call(`getCloudMessage(${gid})`, () => this.client.getCloudMessage(gid, lastMsgId ?? undefined, lastMsgId ? isOld : undefined));
      } catch (err) {
        if (zaloErrorCode(err) === CLOUD_STOP) return null;
        throw err;
      }
    };
    const map = (page: GetCloudMessageResponse) => page.groupMsgs.map((m) => MessageMapper.fromZaloMessage(m, "cloud_history", this.client.ownId));
    /** zca-js paging rule: stop at hasMore = 0, or an empty page that is filtered or does not move the paging position. */
    const lastPage = (page: GetCloudMessageResponse, prevId: string | null) =>
      !page.hasMore || !page.lastMsgId || (page.groupMsgs.length === 0 && (Boolean(page.isFiltered) || page.lastMsgId === prevId));
    const newestOf = (mapped: Message[]): HistoryMark | null =>
      mapped.reduce<HistoryMark | null>((best, m) => (best === null || m.sentAt > best.sentAt ? { msgId: m.msgId, sentAt: m.sentAt } : best), null);
    const save = (status: "running" | "done" | "pending", itemsDelta = 0) =>
      this.state.set(accountId, scope, { status, checkpoint: { ...checkpoint }, itemsDelta });

    // Pass 1: catch up on what arrived since the last run (only once something is stored)
    if (saved) {
      let walk: CatchUpCheckpoint = checkpoint.catchUp ?? { lastMsgId: null, isOld: 0, boundary: checkpoint.newest ?? null, topNewest: null };
      while (budget > 0) {
        const page = await fetchPage(walk.lastMsgId, walk.isOld);
        budget--; pages++;
        const mapped = page ? map(page) : [];
        const topNewest = walk.topNewest ?? newestOf(mapped);
        const boundary = walk.boundary;
        const reached = boundary
          ? mapped.some((m) => m.msgId === boundary.msgId || m.sentAt < boundary.sentAt)
          : mapped.some((m) => this.messages.hasMessage(accountId, m.msgId));
        const done = !page || reached || lastPage(page, walk.lastMsgId);
        if (done) {
          checkpoint.newest = topNewest ?? checkpoint.newest ?? null;
          checkpoint.catchUp = null;
        } else {
          walk = { ...walk, topNewest, lastMsgId: page.lastMsgId, isOld: page.isOld };
          checkpoint.catchUp = walk;
        }
        ingestor.messagesBatch(mapped, () => save("running", mapped.length));
        if (done) break;
      }
    }

    // Pass 2: backfill older history
    while (checkpoint.phase === "backfill" && budget > 0) {
      const prevId = checkpoint.lastMsgId;
      const page = await fetchPage(prevId, checkpoint.isOld);
      budget--; pages++;
      const mapped = page ? map(page) : [];
      if (prevId === null && !checkpoint.newest) checkpoint.newest = newestOf(mapped);
      if (!page || lastPage(page, prevId)) checkpoint.phase = "complete";
      if (page && page.lastMsgId) {
        checkpoint.lastMsgId = page.lastMsgId;
        checkpoint.isOld = page.isOld;
      }
      if (mapped.length > 0) checkpoint.pages++;
      ingestor.messagesBatch(mapped, () => save(checkpoint.phase === "complete" ? "done" : "running", mapped.length));
    }
    save(checkpoint.phase === "complete" && !checkpoint.catchUp ? "done" : "pending");
    return pages;
  }

  /**
   * Phone sync (api.syncMessages). The phone must be online and the owner must confirm the
   * request in the Zalo app. Covers 1-1 and group conversations from `from` (0 = all history) on: the request
   * carries no upper limit, the phone sends what it still keeps (ADR-0009). Not resumable: zca-js hands back
   * everything at the end in one piece, so a run that fails midway is run again; storing is idempotent (one row
   * per msg_id), so a re-run adds nothing twice.
   */
  private async syncFromPhone(accountId: number, from: number, ingestor: IngestPayloadUseCase, summary: AccountSyncSummary, listenerRunning: boolean, signal: AbortSignal): Promise<void> {
    const scope = "phone_sync";
    this.state.set(accountId, scope, { status: "running", checkpoint: { from } });
    this.log.info(`Đồng bộ từ điện thoại từ ${TimeService.describeSince(from)} — hãy mở Zalo trên điện thoại và xác nhận yêu cầu.`);
    let progress = PhoneSyncProgressService.start(this.now());
    let lastLine = "";
    const report = (next: PhoneSyncProgress): void => {
      progress = next;
      const line = PhoneSyncProgressService.describe(next);
      if (line !== lastLine) this.log.info(line);
      lastLine = line;
      this.onPhoneProgress?.(next);
    };
    try {
      this.throwIfStopped();
      await this.limiter.wait();
      this.calls++;
      report(progress);
      const res = await this.client.syncFromPhone({
        from,
        listenerRunning,
        signal,
        onProgress: (p) => report(PhoneSyncProgressService.apply(progress, p, this.now())),
        beforeIdLookup: async () => {
          this.throwIfStopped();
          await this.limiter.wait();
          this.throwIfStopped();
          this.calls++;
          report(PhoneSyncProgressService.countIdLookup(progress, this.now()));
        },
      });
      report(PhoneSyncProgressService.saving(progress, this.now()));
      summary.phoneConversationsReceived = res.conversations.length;
      summary.phonePartsFailed = res.errors.length;
      for (const e of res.errors) summary.errors.push(`phone sync partition ${e.partition}: code ${e.code}`);
      const failedPartitions = new Set(res.errors.map((e) => e.partition));
      const refused = new Map<string, number>();
      let seen = 0;
      let unusableTime = 0;
      try {
        for (const conv of res.conversations) {
          // saving is synchronous: give the event loop a turn first, so a SIGTERM, a cancel or the lease heartbeat that is waiting is
          // delivered (each conversation is its own committed transaction, so another writer in between breaks nothing)
          await new Promise<void>((resolve) => setImmediate(resolve));
          // a stop, or the loss of the listener lease, ends the saving at the next conversation: what is stored stays
          this.throwIfStopped();
          // the lease was taken over meanwhile: not a stop the owner asked for, so it is reported as the reason the pull ended
          if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new AccountSyncStoppedError("Đồng bộ từ điện thoại đã dừng giữa chừng.");
          if (!conv.threadId) { summary.phoneUnresolved++; continue; }
          const mapped = conv.messages.map((m) => MessageMapper.fromSyncedMessage(conv, m, this.client.ownId)).filter((m): m is Message => m !== null);
          // a message without a usable time, or one the database refuses, is skipped and counted, and never ends the saving: whether
          // there were too many is judged once, on the final totals, after everything that arrived is stored
          const unusable = conv.messages.length - mapped.length;
          unusableTime += unusable;
          const skipped = ingestor.messagesBatchSkippingRefused(mapped);
          for (const [reason, n] of skipped.reasons) refused.set(reason, (refused.get(reason) ?? 0) + n);
          seen += conv.messages.length;
          summary.phoneMessagesSkipped += unusable + skipped.count;
          // "stored" is a conversation that has messages in the archive; one that has none (the phone sent none, or every one was
          // unusable or refused) is counted apart, and one whose history part the phone failed to send is neither (the pull ends as an error for it)
          const storedHere = mapped.length - skipped.count;
          if (!failedPartitions.has(conv.partition)) {
            if (storedHere > 0) summary.phoneConversations++;
            else summary.phoneConversationsWithoutMessages++;
          }
        }
      } finally {
        // reasons only (SQLite names a table and a column, never a value): no message content ever reaches the log
        if (unusableTime > 0) this.log.warn(`Điện thoại: bỏ qua ${unusableTime} tin không lưu được (thời gian không dùng được).`);
        for (const [reason, n] of refused) this.log.warn(`Điện thoại: bỏ qua ${n} tin không lưu được (${reason}).`);
      }
      // everything is stored; now the pull is judged on its final totals. Failed history parts, or so many messages not stored that it
      // is not odd data, make it an error (both are named when both happen)
      const problems: string[] = [];
      if (res.errors.length > 0) problems.push(`điện thoại không gửi được ${res.errors.length} phần lịch sử`);
      if (PhoneSyncReportService.isTooManyNotStored(seen, summary.phoneMessagesSkipped)) {
        summary.phoneTooManyNotStored = true;
        problems.push(PhoneSyncReportService.describeNotStored(seen, summary.phoneMessagesSkipped, unusableTime, refused));
      }
      if (problems.length > 0) throw new Error(problems.join("; "));
      this.state.set(accountId, scope, {
        status: "done", checkpoint: { from, completedAt: this.now(), messagesSkipped: summary.phoneMessagesSkipped }, itemsDelta: summary.phoneConversations,
      });
    } catch (err) {
      // redacted once, here: this one text is what sync_state, the run's errors (and so sync_runs.error and MCP), and the stop reason all carry
      const message = SecretRedactionService.redactText((err as Error).message);
      // a stop says how far the storing got too: the owner who pressed it sees what is kept
      const isStop = err instanceof AccountSyncStoppedError || this.signal?.aborted === true;
      summary.phoneStoppedBecause = PhoneSyncReportService.describeStop(summary, isStop ? "Đồng bộ từ điện thoại đã dừng giữa chừng" : message);
      // a database that is locked or full must not hide what the pull did: its summary and reason still go out
      try {
        this.state.set(accountId, scope, { status: "error", error: err instanceof AccountSyncStoppedError ? summary.phoneStoppedBecause : message });
      } catch (stateErr) {
        this.log.warn(`Không ghi được trạng thái phone_sync: ${(stateErr as Error).message}`);
      }
      if (isStop) throw new AccountSyncStoppedError(`${summary.phoneStoppedBecause}.`);
      // the pull ended before it was whole: what was stored stays (a re-run fills in the rest), and it is reported as stopped, never as done
      summary.errors.push(`phone_sync: ${message}`);
      this.log.warn(summary.phoneTooManyNotStored && summary.phonePartsFailed === 0
        ? `Đồng bộ từ điện thoại ${PhoneSyncReportService.describeSavedButNotStored(summary.phoneStoppedBecause)}`
        : `Đồng bộ từ điện thoại dừng giữa chừng: ${summary.phoneStoppedBecause}`);
    }
  }
}
