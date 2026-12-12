import type { Db } from "../../../../core/database/database_adapter.ts";
import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import { DraftRepository } from "../adapters/draft_repository.ts";

/**
 * The owner set a conversation to Chặn (blocked): its pending drafts are discarded with reason `blocked` (ADR-0007 §6
 * step 4, §7.4), decided by the owner on the page or the CLI. Returns how many. Wired in bootstrap after the policy
 * change, since messaging/send_policies must not import drafts.
 */
export const DiscardBlockedDraftsUseCase = {
  execute(db: Db, key: { accountId: number; threadType: ThreadType; zaloThreadId: string }, now: () => number = Date.now): number {
    return new DraftRepository(db, now).discardPendingInThread(key.accountId, key.threadType, key.zaloThreadId, "blocked", "owner_ui");
  },
} as const;
