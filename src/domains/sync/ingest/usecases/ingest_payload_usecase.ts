import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import { ContactRepository } from "../../../directory/contacts/index.ts";
import { GroupRepository } from "../../../directory/groups/index.ts";
import { ZaloEventRepository, type ZaloEvent } from "../../../directory/zalo_events/index.ts";
import { AttachmentRepository } from "../../../media/attachments/index.ts";
import { ConversationRepository } from "../../../messaging/conversations/index.ts";
import {
  MessageEventRepository,
  MessageRepository,
  ReactionRepository,
  type Message,
  type MessageUndo,
  type Reaction,
} from "../../../messaging/messages/index.ts";
import { emptyIngestCounters, type IngestCounters } from "../models/ingest_counters_model.ts";
import type { NewMessage } from "../models/new_message_model.ts";

const { transaction, isRowFault, describeRowFault } = DatabaseAdapter;

/** Messages a batch could not store: how many, and why (SQLite's text per reason, with the count of each). */
export interface SkippedMessages {
  count: number;
  reasons: Map<string, number>;
}

/** Optional observers, called after the write is committed. */
export interface IngestHooks {
  /** A message's attachments were stored or replaced (messages.id); used for media auto-download. */
  onAttachmentsStored?: (messageId: number) => void;
  /**
   * Messages stored for the first time in the committed transaction (webhook notifications). Never
   * called for updates, edits or echoes. A throwing observer is the caller's problem: wrap it.
   */
  onNewMessages?: (messages: NewMessage[]) => void;
}

/**
 * Writes mapped payloads for one account through each owner's repository: resolves/creates the
 * conversation and the contacts involved, then the message, its attachments, reactions, undos and
 * Zalo events. Shared by sync and listen so both paths produce identical rows. Public methods each
 * run in one transaction.
 */
export class IngestPayloadUseCase {
  readonly counters: IngestCounters = emptyIngestCounters();
  readonly accountId: number;
  private readonly db: Db;
  private readonly contacts: ContactRepository;
  private readonly groups: GroupRepository;
  private readonly conversations: ConversationRepository;
  private readonly messages: MessageRepository;
  private readonly attachments: AttachmentRepository;
  private readonly reactionRows: ReactionRepository;
  private readonly messageEvents: MessageEventRepository;
  private readonly zaloEvents: ZaloEventRepository;
  private readonly hooks: IngestHooks;
  /** messages whose attachments were (re)written in the current transaction */
  private withNewAttachments: number[] = [];
  /** messages inserted in the current transaction (only collected when onNewMessages is set) */
  private newMessages: NewMessage[] = [];

  constructor(db: Db, accountId: number, now: () => number = Date.now, hooks: IngestHooks = {}) {
    this.db = db;
    this.accountId = accountId;
    this.hooks = hooks;
    this.contacts = new ContactRepository(db, now);
    this.groups = new GroupRepository(db, now);
    this.conversations = new ConversationRepository(db, now);
    this.messages = new MessageRepository(db, now);
    this.attachments = new AttachmentRepository(db, now);
    this.reactionRows = new ReactionRepository(db, now);
    this.messageEvents = new MessageEventRepository(db, now);
    this.zaloEvents = new ZaloEventRepository(db, now);
  }

  conversationFor(threadType: ThreadType, zaloThreadId: string, nameHint: string | null = null): number {
    if (threadType === "group") {
      const groupId = this.groups.ensureGroup(this.accountId, zaloThreadId, nameHint);
      return this.conversations.ensureConversation(this.accountId, "group", zaloThreadId, { groupId }, null);
    }
    const contactId = this.contacts.ensureContact(this.accountId, zaloThreadId, nameHint);
    return this.conversations.ensureConversation(this.accountId, "user", zaloThreadId, { contactId }, null);
  }

  private writeMessage(m: Message): void {
    // in a 1-1 thread the other party is the thread id; their dName is a good name hint
    const peerName = m.threadType === "user" && !m.isSelf ? m.senderName : null;
    const conv = this.conversationFor(m.threadType, m.zaloThreadId, peerName);
    const sender = m.senderUid ? this.contacts.ensureContact(this.accountId, m.senderUid, m.senderName) : null;
    const res = this.messages.upsertMessage(this.accountId, conv, sender, m);
    if (res.applied) {
      this.attachments.replaceAttachments(res.id, m.attachments);
      if (m.attachments.length > 0) this.withNewAttachments.push(res.id);
    }
    this.conversations.touchConversation(conv, m.sentAt);
    if (res.inserted) {
      this.counters.messagesInserted++;
      if (this.hooks.onNewMessages) {
        this.newMessages.push({
          accountId: this.accountId, messageId: res.id, conversationId: conv, threadType: m.threadType, zaloThreadId: m.zaloThreadId,
          source: m.source, isSelf: m.isSelf, sentAt: m.sentAt, mentionUids: m.mentions.map((x) => x.uid),
        });
      }
    } else if (res.updated) this.counters.messagesUpdated++;
    if (res.edited) this.counters.edits++;
  }

  /** Forget what a rolled-back transaction collected. */
  private discardPending(): void {
    this.withNewAttachments = [];
    this.newMessages = [];
  }

  /** Calls the hooks only after COMMIT, so a slow or failing consumer never holds the write lock. */
  private flushHooks(): void {
    const ids = this.withNewAttachments;
    const fresh = this.newMessages;
    this.discardPending();
    if (fresh.length > 0) this.hooks.onNewMessages?.(fresh);
    if (!this.hooks.onAttachmentsStored) return;
    for (const id of ids) this.hooks.onAttachmentsStored(id);
  }

  /** What a rolled-back transaction leaves behind: nothing collected for the hooks, and the counters as they were. */
  private rollBackTally(counters: IngestCounters): void {
    this.discardPending();
    Object.assign(this.counters, counters);
  }

  private commitMessage(m: Message): void {
    const counters = { ...this.counters };
    try {
      transaction(this.db, () => this.writeMessage(m));
    } catch (err) {
      this.rollBackTally(counters);
      throw err;
    }
  }

  private commitMessagesBatch(list: Message[], afterWrite?: () => void): number {
    const counters = { ...this.counters };
    try {
      transaction(this.db, () => {
        for (const m of list) this.writeMessage(m);
        afterWrite?.();
      });
    } catch (err) {
      this.rollBackTally(counters);
      throw err;
    }
    return this.counters.messagesInserted - counters.messagesInserted;
  }

  message(m: Message): void {
    this.commitMessage(m);
    this.flushHooks();
  }

  /** Many messages in one transaction (a history page). Returns how many were new. */
  messagesBatch(list: Message[], afterWrite?: () => void): number {
    const inserted = this.commitMessagesBatch(list, afterWrite);
    this.flushHooks();
    return inserted;
  }

  /**
   * Phone sync's way to store a conversation: all its messages in one transaction, as messagesBatch does. When the
   * database refuses one message (a value SQLite cannot keep in its column: see DatabaseAdapter.isRowFault), nothing of
   * the batch is kept and the messages are written one by one instead, so exactly the refused ones are skipped; the
   * rest are stored and counted as usual. A failure of the database itself (disk full, locked, corrupt) or of a
   * post-commit hook is not about a message: it is thrown at once without retrying, and ends the work. The skipped are
   * reported by reason (SQLite's own text, which names a column and never a value), never by content.
   */
  messagesBatchSkippingRefused(list: Message[]): SkippedMessages {
    if (list.length === 0) return { count: 0, reasons: new Map() };
    let batchCommitted = false;
    try {
      this.commitMessagesBatch(list);
      batchCommitted = true;
    } catch (err) {
      if (!isRowFault(err)) throw err;
    }
    if (batchCommitted) {
      this.flushHooks();
      return { count: 0, reasons: new Map() };
    }
    const skipped: SkippedMessages = { count: 0, reasons: new Map() };
    for (const m of list) {
      let committed = false;
      try {
        this.commitMessage(m);
        committed = true;
      } catch (err) {
        if (!isRowFault(err)) throw err;
        const reason = describeRowFault(err);
        skipped.count++;
        skipped.reasons.set(reason, (skipped.reasons.get(reason) ?? 0) + 1);
      }
      if (committed) this.flushHooks();
    }
    return skipped;
  }

  reactions(list: Reaction[]): void {
    if (list.length === 0) return;
    transaction(this.db, () => {
      for (const r of list) {
        const conv = this.conversationFor(r.threadType, r.zaloThreadId, r.threadType === "user" && !r.isSelf ? r.reactorName : null);
        const reactor = this.contacts.ensureContact(this.accountId, r.reactorUid, r.reactorName);
        if (this.reactionRows.insertReaction(this.accountId, conv, reactor, r)) this.counters.reactions++;
      }
    });
  }

  undo(u: MessageUndo): void {
    transaction(this.db, () => {
      const conv = this.conversationFor(u.threadType, u.zaloThreadId);
      if (this.messageEvents.recordUndo(this.accountId, conv, u)) this.counters.undos++;
    });
  }

  zaloEvent(e: ZaloEvent): void {
    transaction(this.db, () => {
      if (!this.zaloEvents.insertZaloEvent(this.accountId, e)) return;
      this.counters.events++;
      if (e.category === "group" && e.zaloThreadId) {
        const groupId = this.groups.ensureGroup(this.accountId, e.zaloThreadId, e.groupName);
        this.conversations.ensureConversation(this.accountId, "group", e.zaloThreadId, { groupId }, null);
        for (const ch of e.membership) {
          const contactId = this.contacts.ensureContact(this.accountId, ch.zaloUid, ch.displayName);
          if (ch.change === "join") this.groups.upsertGroupMember(groupId, contactId, null, true, e.occurredAt);
          else if (ch.change === "leave") this.groups.upsertGroupMember(groupId, contactId, null, false, e.occurredAt);
          else this.groups.upsertGroupMember(groupId, contactId, ch.change === "promote" ? "admin" : "member", true);
        }
      }
      if (e.category === "friend" && e.zaloThreadId && (e.eventType === "add" || e.eventType === "remove")) {
        const contactId = this.contacts.ensureContact(this.accountId, e.zaloThreadId, null);
        this.contacts.setFriend(contactId, e.eventType === "add", e.occurredAt);
      }
    });
  }
}
