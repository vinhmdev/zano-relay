import { MessageRepository, type StoredMessage } from "../../messages/index.ts";
import { SendAttemptRepository } from "../../outbound/index.ts";
import { CloudReviewStateRepository } from "../adapters/cloud_review_state_repository.ts";
import { DraftRepository } from "../adapters/draft_repository.ts";
import type { CloudCommand } from "../models/cloud_command_model.ts";
import type { CloudReviewDeps } from "../models/cloud_review_deps_model.ts";
import { DRAFT_LIMITS, DraftConflictError, DraftRefusedError, type Draft } from "../models/draft_model.ts";
import { CloudNoticeService } from "../services/cloud_notice_service.ts";
import { CloudReplyService } from "../services/cloud_reply_service.ts";
import { DiscardDraftUseCase } from "./discard_draft_usecase.ts";
import type { PostCloudNoticesUseCase } from "./post_cloud_notices_usecase.ts";
import type { PostToCloudUseCase } from "./post_to_cloud_usecase.ts";
import type { SendDraftUseCase } from "./send_draft_usecase.ts";

/** A command typed without a quote gets the "reply to the notice" hint if a notice went out this recently. */
const HINT_WINDOW_MS = 30 * 60_000;
/** An "ok" read this long after it was stored, or caught up this long after it was typed (the daemon was down), sends nothing. */
const LATE_REPLY_MS = 2 * 60_000;
/** A code in a quoted Zano-relay post names a closed draft this long after it was made (for the "đã xử lý" answer). */
const CLOSED_CODE_WINDOW_MS = DRAFT_LIMITS.ttlMs * 2;
/** Cloud messages read per tick. */
const BATCH = 50;
/** Sources that are the owner typing now (the listener, its catch-up, cloud history); never phone-sync history or our own sends. */
const LIVE_SOURCES = new Set(["listen", "old_messages", "cloud_history"]);

/**
 * Read the owner's new messages in "Cloud của tôi" and act on his replies to draft notices (ADR-0007 §7.3, "Cloud
 * review, as built"; owner decision 2026-12-12: exactly two commands). A message counts only if it is from the
 * account, typed live, not one Zano-relay sent (its msgId is not in `send_attempts`, it does not start like a
 * Zano-relay post), and quotes the draft's current notice. "ok" sends the draft as that notice shows it; "huỷ" (also
 * "huy", "bỏ", "bo") discards it; any other text sends nothing and gets one hint. Editing is done on the Nháp page.
 *
 * "ok" never sends text the owner was not shown: an edit by the agent drops the notice, and a reply to an older
 * notice, or to one of Zano-relay's answers, gets the current notice again. It never sends into a conversation that
 * moved on since the notice either: any message stored there after the notice (from the other side, the owner's own,
 * another draft sent there) gets the notice again, with that message in it. A late "ok" (the daemon was down) sends nothing. "Cloud của tôi" has no recall and no edit (S1),
 * so nothing here depends on either.
 */
export class AnswerCloudRepliesUseCase {
  private readonly deps: CloudReviewDeps;
  private readonly post: PostToCloudUseCase;
  private readonly notices: PostCloudNoticesUseCase;
  private readonly sends: SendDraftUseCase;
  private readonly drafts: DraftRepository;
  private readonly messages: MessageRepository;
  private readonly attempts: SendAttemptRepository;
  private readonly state: CloudReviewStateRepository;
  private readonly discards: DiscardDraftUseCase;

  constructor(deps: CloudReviewDeps, post: PostToCloudUseCase, notices: PostCloudNoticesUseCase, sends: SendDraftUseCase) {
    this.deps = deps;
    this.post = post;
    this.notices = notices;
    this.sends = sends;
    this.drafts = new DraftRepository(deps.db, deps.now);
    this.messages = new MessageRepository(deps.db, deps.now);
    this.attempts = new SendAttemptRepository(deps.db, deps.now);
    this.state = new CloudReviewStateRepository(deps.db, deps.now);
    this.discards = new DiscardDraftUseCase(deps.db, deps.now);
  }

  /** Move the cursor past every Cloud message stored so far without reading them (the channel is off). */
  skipAll(): void {
    const conv = this.post.cloudConversation();
    if (!conv) return;
    const latest = this.messages.maxMessageId(conv.id);
    if (this.state.cursor(this.deps.accountId) !== latest) this.state.setCursor(this.deps.accountId, latest);
  }

  /** Read the Cloud messages stored since the last call; returns how many were answered. */
  async execute(): Promise<number> {
    const conv = this.post.cloudConversation();
    if (!conv) return 0;
    const cursor = this.state.cursor(this.deps.accountId);
    // the first look ever: what is already there is history, not replies
    if (cursor === null) {
      this.skipAll();
      return 0;
    }
    let handled = 0;
    for (const m of this.messages.listMessagesAfterId(conv.id, cursor, BATCH)) {
      try {
        if (await this.handle(m, conv.id)) handled++;
      } finally {
        this.state.setCursor(this.deps.accountId, m.id);
      }
    }
    return handled;
  }

  private async handle(m: StoredMessage, cloudId: number): Promise<boolean> {
    const text = m.contentText?.trim() ?? "";
    if (!m.isSelf || m.isUndone || text === "") return false;
    // our own post coming back over the listener (its row may be the stored send, source "sent")
    if (this.attempts.listOwnResultMsgIds([m.msgId]).size > 0 || CloudReplyService.isOwnPost(text)) return false;
    if (!LIVE_SOURCES.has(m.source)) return false;
    const command = CloudReplyService.command(text);
    const q = m.quote;
    if (!q) {
      // a note of his own, unless it is a command typed next to a notice instead of as a reply to it
      if (command === null || !this.drafts.hasNoticeSince(this.deps.accountId, this.deps.now() - HINT_WINDOW_MS)) return false;
      await this.post.execute(CloudNoticeService.answer.quoteHint(), null);
      return true;
    }
    const quoted = this.messages.findInConversation(cloudId, q.msgId, q.cliMsgId);
    const named = quoted ? this.drafts.listByCloudMessage(this.deps.accountId, quoted.msgId, null) : [];
    const first = named[0];
    if (named.length > 1 || first?.cloudNoticeStatus === "digest") {
      await this.post.execute(CloudNoticeService.answer.digestHint(), null);
      return true;
    }
    if (first && quoted) {
      await this.act(first, command, m, quoted);
      return true;
    }
    // an older notice of a draft (changed since) or one of Zano-relay's answers: its code names the draft
    const code = CloudReplyService.codeInPost(quoted?.contentText ?? q.text);
    const draft = code === null ? null : this.drafts.findByShortCode(this.deps.accountId, code, CLOSED_CODE_WINDOW_MS);
    if (!draft) return false;
    if (draft.status === "pending") await this.notices.postNotice(draft);
    else await this.answerClosed(draft);
    return true;
  }

  private async act(draft: Draft, command: CloudCommand | null, m: StoredMessage, notice: StoredMessage): Promise<void> {
    const answer = CloudNoticeService.answer;
    if (draft.status !== "pending") return this.answerClosed(draft);
    if (command === null) {
      await this.post.execute(answer.hint(draft), draft.id);
      return;
    }
    if (command === "discard") return this.discard(draft);
    if (this.isLate(m)) {
      await this.post.execute(answer.late(draft), draft.id);
      return;
    }
    // the conversation moved on since the notice was written (even while it waited to go out): show him what came, with
    // the draft, and wait for a new "ok". By row order only: a message caught up late may carry a time before the draft.
    // From anyone: the owner's own reply or another draft sent there (two drafts for one question) counts too.
    const seen = draft.cloudNoticeSeenMessageId ?? notice.id;
    if (draft.conversationId !== null && this.messages.countStoredAfter(draft.conversationId, seen) > 0) {
      await this.notices.postNotice(draft);
      return;
    }
    await this.send(draft, m);
  }

  /**
   * A late "ok" sends nothing. Read long after it was stored (this machine's clock on both sides), or, when it came by a
   * catch-up rather than live, typed long before it was stored (Zalo's time against this machine's: only there can a
   * clock that differs matter, so a Mac running ahead never makes a live "ok" late).
   */
  private isLate(m: StoredMessage): boolean {
    if (this.deps.now() - m.storedAt > LATE_REPLY_MS) return true;
    return m.source !== "listen" && m.storedAt - m.sentAt > LATE_REPLY_MS;
  }

  private async send(draft: Draft, m: StoredMessage): Promise<void> {
    const answer = CloudNoticeService.answer;
    try {
      const r = await this.sends.executeFromCloud(draft.id, draft.version, m.msgId);
      this.deps.log.info(`Chủ tài khoản duyệt nháp ${draft.shortCode} trong "Cloud của tôi": ${r.status}`);
      const text = r.status === "sent" ? answer.sent(r.draft)
        : r.status === "dry_run" ? answer.dryRun(r.draft)
          : r.status === "failed" ? answer.failed(r.draft, r.reason ?? "lỗi không rõ")
            : answer.refused(r.draft, r.reason ?? "bị từ chối");
      await this.post.execute(text, draft.id);
    } catch (err) {
      if (err instanceof DraftConflictError) return this.answerClosed(this.drafts.get(draft.id) ?? draft);
      if (err instanceof DraftRefusedError) {
        await this.post.execute(answer.refused(draft, err.message), draft.id);
        return;
      }
      const now = this.drafts.get(draft.id);
      await this.post.execute(answer.failed(now ?? draft, (err as Error).message), draft.id);
    }
  }

  private async discard(draft: Draft): Promise<void> {
    try {
      const done = this.discards.execute(draft.id, { who: "owner", version: draft.version, note: null, via: "owner_zalo" });
      this.deps.log.info(`Chủ tài khoản bỏ nháp ${draft.shortCode} trong "Cloud của tôi"`);
      await this.post.execute(CloudNoticeService.answer.discarded(done), draft.id);
    } catch (err) {
      if (!(err instanceof DraftConflictError)) throw err;
      await this.answerClosed(this.drafts.get(draft.id) ?? draft);
    }
  }

  private async answerClosed(draft: Draft): Promise<void> {
    const answer = CloudNoticeService.answer;
    await this.post.execute(draft.status === "sending" ? answer.sending(draft) : answer.closed(draft, this.deps.timeZone), draft.id);
  }
}
