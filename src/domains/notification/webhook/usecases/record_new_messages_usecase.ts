import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import { MessageRepository } from "../../../messaging/messages/index.ts";
import { CloudThreadRepository } from "../../../messaging/outbound/index.ts";
import { GetSendPolicyUseCase, SendPolicyRuleService } from "../../../messaging/send_policies/index.ts";
import type { NewMessage } from "../../../sync/ingest/index.ts";
import { NotificationBatchRepository } from "../adapters/notification_batch_repository.ts";
import type { NotifySettings } from "../models/notify_settings_model.ts";
import { NotificationRuleService } from "../services/notification_rule_service.ts";

/**
 * The ingest hook: adds each notifiable new message to its conversation's batch, in one short
 * transaction, and does nothing else (no HTTP, no waiting). The delivery loop turns due batches into
 * deliveries. Returns how many messages were added. Besides the webhook's own rules, the conversation's send mode
 * filters (ADR-0007 §8.1): nothing from a blocked or hidden conversation; in a
 * `mention_only` group only a message that tags the owner opens a batch (@All does not count). Nothing from the linked
 * "Cloud của tôi" either: it is hidden from agents like a hidden conversation.
 */
export class RecordNewMessagesUseCase {
  private readonly db: Db;
  private readonly settings: NotifySettings;
  private readonly now: () => number;
  private readonly batches: NotificationBatchRepository;
  private readonly messages: MessageRepository;
  /** account id → its Zalo uid, to spot @mentions of the account */
  private readonly ownUids = new Map<number, string | null>();

  constructor(db: Db, settings: NotifySettings, now: () => number = Date.now) {
    this.db = db;
    this.settings = settings;
    this.now = now;
    this.batches = new NotificationBatchRepository(db, now);
    this.messages = new MessageRepository(db, now);
  }

  private ownUid(accountId: number): string | null {
    if (!this.ownUids.has(accountId)) {
      this.ownUids.set(accountId, ListAccountsUseCase.execute(this.db).find((a) => a.id === accountId)?.zaloUid ?? null);
    }
    return this.ownUids.get(accountId) ?? null;
  }

  execute(messages: NewMessage[]): number {
    if (messages.length === 0) return 0;
    const t = this.now();
    const policies = new GetSendPolicyUseCase(this.db);
    const clouds = new Set(new CloudThreadRepository(this.db).listAll().map((c) => `${c.accountId}:${c.zaloThreadId}`));
    return DatabaseAdapter.transaction(this.db, () => {
      let added = 0;
      for (const m of messages) {
        if (m.threadType === "user" && clouds.has(`${m.accountId}:${m.zaloThreadId}`)) continue;
        const storedSince = () => this.messages.sourcesSentSince(m.conversationId, m.sentAt);
        const batch = this.batches.getBatch(m.conversationId);
        if (!NotificationRuleService.isNotifiable(m, this.settings, batch, t, storedSince)) continue;
        const own = this.ownUid(m.accountId);
        const mentionsSelf = own !== null && m.mentionUids.includes(own);
        const policy = policies.execute({ accountId: m.accountId, threadType: m.threadType, zaloThreadId: m.zaloThreadId });
        if (!SendPolicyRuleService.isPingable(policy, mentionsSelf, (batch?.pendingCount ?? 0) > 0)) continue;
        this.batches.addToBatch({
          conversationId: m.conversationId, accountId: m.accountId, messageId: m.messageId, sentAt: m.sentAt, mentionsSelf,
        });
        added++;
      }
      return added;
    });
  }
}
