import type { IngestCounters } from "../../ingest/index.ts";
import type { SyncRun } from "../../sync_runs/index.ts";

export interface AccountSyncOptions {
  /** Minimum gap between two Zalo API calls (ms). Default 1500. */
  delayMs: number;
  /** Retries per call, exponential backoff with jitter. Default 3. */
  retries: number;
  /** Friends: names, avatars, friend flag. Default true. */
  contacts: boolean;
  /** Group info and members (joined / left). Default true. */
  groups: boolean;
  /** Fetch group history via getCloudMessage. Default true. */
  groupHistory: boolean;
  /** Max pages (≤50 messages each) per group per run, new + backfill together. Default 20. */
  maxPagesPerGroup: number;
  /** Only these Zalo group ids (history + members). Default: all. */
  groupIds?: string[];
  /** Run phone sync (api.syncMessages) for messages newer than this epoch ms. Default: off. */
  phoneSince?: number | null;
  /**
   * Phone sync over the listener this process already runs and owns (the daemon) instead of
   * taking the listener lease and opening a socket. Default false.
   */
  viaOwnListener?: boolean;
  groupInfoBatch: number;
  memberBatch: number;
  /** How often sync_runs.heartbeat_at is refreshed while the run is going. */
  heartbeatMs: number;
  /** listener-lease heartbeat of a CLI phone sync (default LEASE_HEARTBEAT_MS) */
  leaseHeartbeatMs?: number;
}


export interface AccountSyncSummary {
  accountId: number;
  friends: number;
  groups: number;
  members: number;
  groupHistoryPages: number;
  /** conversations of the phone pull with their messages stored (at least one message stored, and no history part the phone failed to send) */
  phoneConversations: number;
  /** conversations with an id that have no message in the archive after the pull: the phone sent none in the range, or every one was unusable or refused */
  phoneConversationsWithoutMessages: number;
  /** conversations the phone sent that Zalo gave no id for: not stored */
  phoneUnresolved: number;
  /** conversations the phone sent, stored or not: the total `phoneConversations` is read against */
  phoneConversationsReceived: number;
  /** messages the phone sent that could not be stored (a value the database refuses) or read (no usable time) */
  phoneMessagesSkipped: number;
  /** pieces of the history the phone itself failed to send (zca-js `errors`): the rest of the result is still stored */
  phonePartsFailed: number;
  /** why the phone pull stopped before storing everything it received; null when it went through to the end */
  phoneStoppedBecause: string | null;
  /** the pull ended because too many messages could not be stored (judged on the final totals): a re-run gives the same result, so no one is told to run it again for them */
  phoneTooManyNotStored: boolean;
  apiCalls: number;
  ingest: IngestCounters;
  errors: string[];
}

/** A message position in a group's history. */
export interface HistoryMark {
  msgId: string;
  sentAt: number;
}

/** An unfinished walk from the newest page down to the newest message known before it started. */
export interface CatchUpCheckpoint {
  /** where to resume the walk (null = start at the newest page) */
  lastMsgId: string | null;
  isOld: number;
  /** stop once the walk reaches this message (or anything older); null = stop at any stored message */
  boundary: HistoryMark | null;
  /** newest message seen when this walk started; becomes `newest` when the walk completes */
  topNewest: HistoryMark | null;
}

/** Another sync run of the same account is still alive (two runs never overlap, in any process). */
export class AccountSyncBusyError extends Error {
  override name = "AccountSyncBusyError";
  /** the live run that refused this one, so a caller in the same process can name it (QA df55bfe #3) */
  readonly busy: SyncRun | null;

  constructor(message: string, busy: SyncRun | null = null) {
    super(message);
    this.busy = busy;
  }
}

/** `sync --phone-sync` refused because a live `listen` process owns the account's web listener. */
/** The run was stopped from outside (the config UI's Ctrl+C); it resumes from its checkpoints next time. */
export class AccountSyncStoppedError extends Error {
  override name = "AccountSyncStoppedError";
}

export class AccountSyncPhoneSyncBlockedError extends Error {
  override name = "AccountSyncPhoneSyncBlockedError";
}

export interface GroupHistoryCheckpoint {
  /** 'backfill' until Zalo says there is nothing older, then 'complete'. */
  phase: "backfill" | "complete";
  /** where to resume the backward walk */
  lastMsgId: string | null;
  isOld: number;
  pages: number;
  /** newest message that is known to be stored with no gap below it */
  newest?: HistoryMark | null;
  /** a catch-up walk that ran out of page budget; resumed first on the next run */
  catchUp?: CatchUpCheckpoint | null;
}
