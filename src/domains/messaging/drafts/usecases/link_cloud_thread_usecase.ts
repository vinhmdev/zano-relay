import { randomInt } from "node:crypto";
import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import { ConversationRepository } from "../../conversations/index.ts";
import { MessageRepository } from "../../messages/index.ts";
import { CloudThreadRepository, SendAttemptRepository, type CloudThread } from "../../outbound/index.ts";
import { CloudReviewStateRepository, type CloudLinkRequest } from "../adapters/cloud_review_state_repository.ts";
import { DraftRepository } from "../adapters/draft_repository.ts";
import { CloudReplyService } from "../services/cloud_reply_service.ts";
import { DraftRuleService } from "../services/draft_rule_service.ts";

/** Characters of a link code: the short-code alphabet, one of them a digit. */
const LINK_CODE_LENGTH = 4;
/** What the owner types in "Cloud của tôi", before the code. */
const LINK_WORD = "Zano";
/** The owner's own notes read per round while waiting for the code. */
const BATCH = 200;
/** Zalo's clock (a message's sent_at) may run behind this Mac's by this much without a line typed after the code being missed. */
const CLOCK_SLACK_MS = 2 * 60_000;
/** Sources that are the owner typing now, never phone-sync history or our own sends. */
const LIVE_SOURCES = new Set(["listen", "old_messages", "cloud_history"]);

/**
 * Where linking "Cloud của tôi" stands, for the page. Linked: the thread's name as stored, whether the owner confirmed on
 * the page that it is "Cloud của tôi" (nothing is posted there before), and how many messages someone other than the
 * account wrote there since the link (any, and Zano-relay stops posting there: it may not be Cloud).
 */
export type CloudLinkState =
  | { kind: "linked"; cloud: CloudThread; name: string | null; isConfirmed: boolean; foreignCount: number; line: string | null }
  | { kind: "waiting"; request: CloudLinkRequest; line: string }
  | { kind: "none" };

function newCode(random: (max: number) => number): string {
  const alphabet = DraftRuleService.SHORT_CODE_ALPHABET;
  const digits = [...alphabet].filter((c) => /[0-9]/.test(c));
  for (;;) {
    const code = Array.from({ length: LINK_CODE_LENGTH }, () => alphabet[random(alphabet.length)] ?? "").join("");
    if ([...code].some((c) => digits.includes(c))) return code;
  }
}

/**
 * Link "Cloud của tôi" (ADR-0007 §7.2, "Cloud review, as built"). It is a 1-1 thread with a Zalo-owned account whose id
 * is not the account's own uid (Zalo refuses a send there, S1), so its id is learnt from the owner, never hardcoded:
 * while the Cloud review is on and nothing is linked, a link code is open ("Zano K7M4", shown on the Nháp screen); the
 * owner types that line in "Cloud của tôi" on his phone; the daemon finds the account's own note with exactly that line,
 * typed live after the code opened and not sent by Zano-relay itself (an agent's or the page's send of that text never
 * links), in a 1-1 thread where nobody else ever wrote, and stores that thread (`cloud_threads`). A note with the line in
 * a thread with someone else in it is never linked (it could be a person's chat). A person whose messages were never
 * stored here cannot be told apart that way, so the page names the thread and the owner confirms it is "Cloud của tôi"
 * before anything is posted there, or undoes the link ("Bỏ nối"). Nothing is sent while linking.
 */
export class LinkCloudThreadUseCase {
  private readonly db: Db;
  private readonly accountId: number;
  private readonly now: () => number;
  private readonly log: Logger;
  private readonly random: (max: number) => number;
  private readonly state: CloudReviewStateRepository;
  private readonly clouds: CloudThreadRepository;
  private readonly messages: MessageRepository;
  private readonly conversations: ConversationRepository;
  private readonly attempts: SendAttemptRepository;
  private readonly drafts: DraftRepository;

  constructor(db: Db, accountId: number, now: () => number, log: Logger, random: (max: number) => number = randomInt) {
    this.db = db;
    this.accountId = accountId;
    this.now = now;
    this.log = log;
    this.random = random;
    this.state = new CloudReviewStateRepository(db, now);
    this.clouds = new CloudThreadRepository(db);
    this.messages = new MessageRepository(db, now);
    this.conversations = new ConversationRepository(db, now);
    this.attempts = new SendAttemptRepository(db, now);
    this.drafts = new DraftRepository(db, now);
  }

  /** The line the owner types for a code. */
  static lineFor(code: string): string {
    return `${LINK_WORD} ${code}`;
  }

  read(): CloudLinkState {
    const cloud = this.clouds.get(this.accountId);
    if (cloud) {
      const conv = this.conversations.conversationsByZaloThreadId(cloud.zaloThreadId).find((c) => c.accountId === this.accountId && c.threadType === "user");
      const foreignCount = conv ? this.messages.countFromOthers(conv.id, cloud.linkedMessageId ?? 0) : 0;
      // a thread with no known name is named by its Zalo id: the page says "no name" instead of showing that id
      const name = conv && conv.name.trim() !== "" && conv.name !== conv.zaloThreadId ? conv.name : null;
      // the line the owner typed there: the page asks him to find it in "Cloud của tôi" before he confirms
      const note = cloud.linkedMessageId === null ? null : this.messages.getStoredMessage(cloud.linkedMessageId);
      const line = note?.contentText?.trim() || null;
      return { kind: "linked", cloud, name, isConfirmed: cloud.confirmedAt !== null, foreignCount, line };
    }
    const request = this.state.linkRequest(this.accountId);
    return request ? { kind: "waiting", request, line: LinkCloudThreadUseCase.lineFor(request.code) } : { kind: "none" };
  }

  /** Open a link code unless "Cloud của tôi" is linked or a code is already open; returns where linking stands. */
  request(): CloudLinkState {
    if (this.clouds.get(this.accountId)) return this.read();
    if (!this.state.linkRequest(this.accountId)) {
      // the owner's notes are read from here on: a line typed before the code existed is not the answer to it
      this.state.openLinkRequest(this.accountId, { code: newCode(this.random), requestedAt: this.now() }, this.messages.maxAccountMessageId(this.accountId));
    }
    return this.read();
  }

  /**
   * The owner confirmed on the page that the linked thread is "Cloud của tôi": notices may go there from now on. With
   * `linkedAt`, only the link the page showed; false when that is no longer the link.
   */
  confirm(linkedAt?: number): boolean {
    const isConfirmed = this.clouds.confirm(this.accountId, this.now(), linkedAt);
    if (isConfirmed) this.log.info("Chủ tài khoản xác nhận hội thoại đã nối là \"Cloud của tôi\"");
    return isConfirmed;
  }

  /**
   * Undo the link (the owner's "Bỏ nối" on the page): the thread is forgotten, the open code too, and the pending drafts
   * lose their notices so each gets a new one in the thread linked next. Nothing is sent.
   */
  unlink(): CloudLinkState {
    this.clouds.unlink(this.accountId);
    this.state.closeLinkRequest(this.accountId, this.messages.maxAccountMessageId(this.accountId));
    this.drafts.forgetNotices(this.accountId);
    this.log.info("Chủ tài khoản đã bỏ nối \"Cloud của tôi\"");
    return this.read();
  }

  /** Look for the owner's line once; true when a thread is linked (now or before), confirmed or not. */
  execute(): boolean {
    if (this.clouds.get(this.accountId)) return true;
    const request = this.state.linkRequest(this.accountId);
    if (!request) return false;
    const account = ListAccountsUseCase.execute(this.db).find((a) => a.id === this.accountId);
    const expected = CloudReplyService.fold(LinkCloudThreadUseCase.lineFor(request.code));
    let after = this.state.cursor(this.accountId) ?? 0;
    for (;;) {
      const notes = this.messages.listOwnUserThreadMessagesAfterId(this.accountId, after, BATCH);
      if (notes.length === 0) return false;
      const ownSends = this.attempts.listOwnResultMsgIds(notes.map((m) => m.msgId));
      for (const m of notes) {
        if (!LIVE_SOURCES.has(m.source) || CloudReplyService.fold(m.contentText ?? "") !== expected) continue;
        // typed after the code opened, by the owner himself: never a line Zano-relay sent (an agent's send of that text)
        if (m.sentAt < request.requestedAt - CLOCK_SLACK_MS || ownSends.has(m.msgId)) continue;
        const conv = this.conversations.getConversation(m.conversationId);
        if (!conv || conv.threadType !== "user" || conv.zaloThreadId === account?.zaloUid) continue;
        const others = this.messages.countFromOthers(conv.id);
        if (others > 0) {
          this.log.warn(`Mã nối "Cloud của tôi" được gõ trong một hội thoại có ${others} tin của người khác; không nối. Gõ lại trong "Cloud của tôi".`);
          continue;
        }
        this.clouds.link(this.accountId, conv.zaloThreadId, m.id, this.now());
        this.state.closeLinkRequest(this.accountId, m.id);
        this.log.info(`Đã nối "Cloud của tôi" (hội thoại ${conv.zaloThreadId}) từ ghi chú của chủ tài khoản; chờ xác nhận trên trang Nháp`);
        return true;
      }
      const last = notes.at(-1);
      if (!last) return false;
      this.state.setCursor(this.accountId, last.id);
      if (notes.length < BATCH) return false;
      after = last.id;
    }
  }
}
