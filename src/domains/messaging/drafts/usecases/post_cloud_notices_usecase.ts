import { MessageRepository, type StoredMessage } from "../../messages/index.ts";
import { CloudThreadRepository } from "../../outbound/index.ts";
import { CloudNoticePostRepository } from "../adapters/cloud_notice_post_repository.ts";
import { DraftRepository } from "../adapters/draft_repository.ts";
import type { CloudReviewDeps } from "../models/cloud_review_deps_model.ts";
import type { Draft } from "../models/draft_model.ts";
import { CloudNoticeService, type NoticeAnchor, type NoticeNewer } from "../services/cloud_notice_service.ts";
import type { PostToCloudUseCase } from "./post_to_cloud_usecase.ts";

const TEN_MINUTES_MS = 10 * 60_000;
const HOUR_MS = 3_600_000;
/** A notice that did not go out is tried again this long after, while the draft is still pending. */
const NOTICE_RETRY_MS = 10 * 60_000;

function anchorOf(m: StoredMessage | null): NoticeAnchor | null {
  return m ? { senderName: m.senderName, sentAt: m.sentAt, text: m.contentText } : null;
}

/**
 * Post the notices of pending drafts that have none yet to "Cloud của tôi" (ADR-0007 §7.2): one per draft while under
 * the cap, else one digest for all of them (CloudNoticeService.plan). The drafts table is the outbox: a draft made
 * while the daemon was down gets its notice when it is back, if still pending. A notice that did not go out is marked
 * `failed` and tried again after 10 minutes while the draft is pending. A draft that changed while its notice was going
 * out (an edited send from the page, refused) keeps no notice, so its new text gets one at the next tick.
 */
export class PostCloudNoticesUseCase {
  private readonly deps: CloudReviewDeps;
  private readonly post: PostToCloudUseCase;
  private readonly drafts: DraftRepository;
  private readonly messages: MessageRepository;
  private readonly clouds: CloudThreadRepository;
  private readonly posts: CloudNoticePostRepository;

  constructor(deps: CloudReviewDeps, post: PostToCloudUseCase) {
    this.deps = deps;
    this.post = post;
    this.drafts = new DraftRepository(deps.db, deps.now);
    this.messages = new MessageRepository(deps.db, deps.now);
    this.clouds = new CloudThreadRepository(deps.db);
    this.posts = new CloudNoticePostRepository(deps.db);
  }

  /** How many notices (or digests) went out. */
  async execute(): Promise<number> {
    const { accountId, now } = this.deps;
    const waiting = this.drafts.listWaitingForNotice(accountId, NOTICE_RETRY_MS);
    if (waiting.length === 0) return 0;
    const t = now();
    const plan = CloudNoticeService.plan(waiting, {
      // notices and digests only: Zano-relay's answers follow the owner's own replies, so they never eat the room
      postsInTenMinutes: this.posts.countSince(accountId, t - TEN_MINUTES_MS),
      postsInHour: this.posts.countSince(accountId, t - HOUR_MS),
      lastDigestAt: this.posts.lastDigestAt(accountId),
    }, t);
    if (plan.kind === "wait") return 0;
    if (plan.kind === "digest") {
      const linkedAt = this.clouds.get(accountId)?.linkedAt ?? null;
      const r = await this.post.execute(CloudNoticeService.digest(plan.drafts), null);
      // a post that failed may still have reached Cloud ("Tin có thể đã tới"): it counts too, so the cap errs on fewer posts
      if (r.status === "sent" || r.status === "failed") this.posts.record(accountId, "digest", now());
      // the link changed while the digest waited (Bỏ nối, a new link): its drafts keep none and go to the thread linked next
      if ((this.clouds.get(accountId)?.linkedAt ?? null) !== linkedAt) return 0;
      for (const d of plan.drafts) {
        this.drafts.markNotice(d.id, d.version, { status: r.status === "sent" ? "digest" : "failed", msgId: r.resultMsgId ?? null, at: now(), seenMessageId: null });
      }
      if (r.status === "sent") this.deps.log.info(`Đã gửi một tin gom ${plan.drafts.length} nháp vào "Cloud của tôi"`);
      return 1;
    }
    for (const d of plan.drafts) await this.postNotice(d);
    return plan.drafts.length;
  }

  /**
   * Post the full notice of one pending draft, with the messages that came after it was written, and make it the
   * draft's current notice (only "ok" to that one sends). True when it went out.
   */
  async postNotice(d: Draft): Promise<boolean> {
    // read before the text is written: a message stored from here on, even while the post waits for its turn, is one
    // the notice may not show, so an "ok" to it sends nothing (AnswerCloudRepliesUseCase)
    const seenMessageId = d.conversationId === null ? null : this.messages.maxMessageId(d.conversationId);
    const linkedAt = this.clouds.get(this.deps.accountId)?.linkedAt ?? null;
    const r = await this.post.execute(CloudNoticeService.notice(d, this.anchor(d), this.deps.timeZone, this.newer(d, false), this.newer(d, true)), d.id);
    const isSent = r.status === "sent";
    // every post counts toward the cap, also one to a thread unlinked meanwhile and one that failed (it may have arrived)
    if (isSent || r.status === "failed") this.posts.record(this.deps.accountId, "notice", this.deps.now());
    // the page undid the link while the post waited for its turn: the notice belongs to a thread no longer linked, so
    // the draft keeps none and gets one in the thread linked next
    if ((this.clouds.get(this.deps.accountId)?.linkedAt ?? null) !== linkedAt) return false;
    this.drafts.markNotice(d.id, d.version, { status: isSent ? "sent" : "failed", msgId: r.resultMsgId ?? null, at: this.deps.now(), seenMessageId });
    if (isSent) this.deps.log.info(`Đã gửi nháp ${d.shortCode} (${d.targetLabel}) vào "Cloud của tôi"`);
    return isSent;
  }

  private anchor(d: Draft): NoticeAnchor | null {
    return anchorOf(d.inResponseToMessageId === null ? null : this.messages.getStoredMessage(d.inResponseToMessageId));
  }

  /**
   * What came in the conversation after the draft was written: sent or stored since (history caught up late carries an
   * earlier time) and, once a notice went out, whatever was stored after it was written. From the other side, or (`isSelf`)
   * from the account: the owner's own reply, another draft or send that went there.
   */
  private newer(d: Draft, isSelf: boolean): NoticeNewer | null {
    if (d.conversationId === null) return null;
    const { count, latest } = this.messages.messagesAfter(d.conversationId, { sinceMs: d.createdAt, afterId: d.cloudNoticeSeenMessageId, isSelf });
    return { count, latest: anchorOf(latest) };
  }
}
