import { CloudReviewSettingsRepository } from "../adapters/cloud_review_settings_repository.ts";
import { DraftRepository } from "../adapters/draft_repository.ts";
import type { CloudReviewDeps } from "../models/cloud_review_deps_model.ts";
import { AnswerCloudRepliesUseCase } from "./answer_cloud_replies_usecase.ts";
import { CloseRepliedDraftsUseCase } from "./close_replied_drafts_usecase.ts";
import { PostCloudNoticesUseCase } from "./post_cloud_notices_usecase.ts";
import { LinkCloudThreadUseCase } from "./link_cloud_thread_usecase.ts";
import { PostToCloudUseCase } from "./post_to_cloud_usecase.ts";
import { SendDraftUseCase } from "./send_draft_usecase.ts";

/** How often the daemon looks at drafts and at "Cloud của tôi" (ADR-0007 §7.2: every 3 s, one indexed query each). */
const DEFAULT_POLL_MS = 3_000;
/**
 * How long after the listener (re)connects before replies are read: the catch-up of what it missed comes in one batch
 * per thread type, and an "ok" must not be read before the batch with the draft's conversation (review round 3, I2).
 */
const DEFAULT_CATCH_UP_SETTLE_MS = 20_000;

export interface RunCloudReviewOptions {
  /** the instance's config.yaml: its `cloud_review.enabled` is the switch, read at every tick */
  configFile: string;
  /** `send.dry_run` as the daemon read it at start (its write pipeline keeps it): a dry run sends nothing, so the channel pauses */
  isDryRun: boolean;
  pollMs?: number;
  /** how long the listener must have been connected before replies are read (default 20 s) */
  catchUpSettleMs?: number;
}

/**
 * The daemon's loop for drafts (ADR-0007 §7.2 to §7.4), one tick every 3 s, never two at once, so no Cloud post is in
 * flight while replies are read (its msgId is known before its listener copy is looked at). Each tick: expired drafts
 * are written down; drafts the owner answered himself close; while the Cloud review switch is on, "Cloud của tôi" is
 * linked if it is not yet (a link code waits for the owner's note, then his confirmation on the page that the thread
 * named there is "Cloud của tôi"; this sends nothing, so it still runs while `send.dry_run` is on); and, when
 * `send.dry_run` is also off (in the file now and when the daemon started), once the listener has been connected long
 * enough to store what it missed, the owner's replies there are read and answered, and new drafts get their notices.
 * While it is off, paused on `send.dry_run`, or someone other than the account has written in the linked thread, the
 * Cloud messages are skipped, so turning it on never replays old replies.
 */
export class RunCloudReviewUseCase {
  private readonly deps: CloudReviewDeps;
  private readonly opts: RunCloudReviewOptions;
  private readonly drafts: DraftRepository;
  private readonly replies: AnswerCloudRepliesUseCase;
  private readonly link: LinkCloudThreadUseCase;
  private readonly notices: PostCloudNoticesUseCase;
  private readonly replied: CloseRepliedDraftsUseCase;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private isStopped = true;
  /** what the last tick said about the switch, so a change is logged once */
  private lastState: string | null = null;
  /** whether the last tick found someone else writing in the linked thread */
  private wasSuspect = false;

  constructor(deps: CloudReviewDeps, opts: RunCloudReviewOptions) {
    this.deps = deps;
    this.opts = opts;
    const post = new PostToCloudUseCase(deps);
    this.drafts = new DraftRepository(deps.db, deps.now);
    this.notices = new PostCloudNoticesUseCase(deps, post);
    this.replies = new AnswerCloudRepliesUseCase(deps, post, this.notices, new SendDraftUseCase(deps.db, deps.outbound, deps.now));
    this.link = new LinkCloudThreadUseCase(deps.db, deps.accountId, deps.now, deps.log);
    this.replied = new CloseRepliedDraftsUseCase(deps);
  }

  start(): void {
    if (!this.isStopped) return;
    this.isStopped = false;
    this.schedule(0);
  }

  /** Stop after the tick in progress (if any) ends. */
  async stop(): Promise<void> {
    this.isStopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.running;
  }

  private schedule(ms: number): void {
    if (this.isStopped) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.running = this.tick().finally(() => {
        this.running = null;
        this.schedule(this.opts.pollMs ?? DEFAULT_POLL_MS);
      });
    }, ms);
    this.timer.unref();
  }

  /** One pass; never throws (a failure is logged and the next tick tries again). */
  async tick(): Promise<void> {
    try {
      this.drafts.closeDue();
      this.replied.execute();
      const state = this.switchState();
      if (state.label !== this.lastState) {
        this.lastState = state.label;
        this.deps.log.info(`Duyệt nháp trong "Cloud của tôi": ${state.label}`);
      }
      if (state.kind === "off") {
        this.replies.skipAll();
        return;
      }
      // Linking never sends anything to Zalo: only reads local SQLite for the owner's link line, so linking and
      // confirmation work even while send.dry_run pauses posting notices and acting on replies.
      this.link.request();
      const isLinked = this.link.execute();
      if (state.kind === "dry_run") {
        this.replies.skipAll();
        return;
      }
      if (!isLinked) return;
      if (this.isLinkSuspect() || !this.isLinkConfirmed()) {
        this.replies.skipAll();
        return;
      }
      // replies wait (they are not skipped) until the listener is up and what it missed is stored
      if (!this.isCaughtUp()) return;
      await this.replies.execute();
      await this.notices.execute();
    } catch (err) {
      this.deps.log.warn(`Duyệt nháp trong "Cloud của tôi" gặp lỗi (thử lại sau): ${(err as Error).message}`);
    }
  }

  /**
   * Someone other than the account wrote in the linked thread since the link: it may be a person's chat, not "Cloud của
   * tôi", so nothing is posted or read there until the owner undoes the link on the page (logged once).
   */
  private isLinkSuspect(): boolean {
    const state = this.link.read();
    const isSuspect = state.kind === "linked" && state.foreignCount > 0;
    if (isSuspect && !this.wasSuspect) {
      this.deps.log.warn("Có người khác nhắn trong hội thoại đã nối làm \"Cloud của tôi\"; Zano-relay ngừng gửi vào đó. Bỏ nối trên trang Nháp rồi nối lại.");
    }
    this.wasSuspect = isSuspect;
    return isSuspect;
  }

  /** The owner confirmed on the page that the linked thread is "Cloud của tôi"; nothing is posted or read there before. */
  private isLinkConfirmed(): boolean {
    const state = this.link.read();
    return state.kind === "linked" && state.isConfirmed;
  }

  /** The listener is connected and has been long enough for its catch-up to be stored. */
  private isCaughtUp(): boolean {
    const readyFor = this.deps.listenerReadyForMs();
    return readyFor !== null && readyFor >= (this.opts.catchUpSettleMs ?? DEFAULT_CATCH_UP_SETTLE_MS);
  }

  /** `"on"` / `"dry_run"` / `"off"` and its log label. A config.yaml that cannot be read counts as off (fail closed). */
  private switchState(): { kind: "on" | "dry_run" | "off"; label: string } {
    let isEnabled: boolean;
    try {
      isEnabled = new CloudReviewSettingsRepository(this.opts.configFile).read().isEnabled;
    } catch (err) {
      return { kind: "off", label: `tắt (không đọc được file cấu hình: ${(err as Error).message})` };
    }
    if (!isEnabled) return { kind: "off", label: "tắt" };
    if (this.opts.isDryRun || this.isDryRunInFile()) {
      return { kind: "dry_run", label: "tạm dừng vì send.dry_run đang bật (không gửi thật được)" };
    }
    return { kind: "on", label: "bật" };
  }

  /** `send.dry_run` as config.yaml says now; a file that cannot be read counts as a dry run (fail closed). */
  private isDryRunInFile(): boolean {
    try {
      return new CloudReviewSettingsRepository(this.opts.configFile).isDryRun();
    } catch {
      return true;
    }
  }
}
