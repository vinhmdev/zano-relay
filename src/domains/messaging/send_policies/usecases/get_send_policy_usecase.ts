import type { Db } from "../../../../core/database/database_adapter.ts";
import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import { ConversationPolicyRepository } from "../adapters/conversation_policy_repository.ts";
import { SendPolicyDefaultRepository } from "../adapters/send_policy_default_repository.ts";
import type { ConversationPolicyKey } from "../models/conversation_policy_model.ts";
import type { SendPolicy } from "../models/send_policy_model.ts";
import { SendPolicyRuleService } from "../services/send_policy_rule_service.ts";

/**
 * The policy that applies to a conversation now, read from the database on every call (so the owner's change on the
 * page reaches every running process at its next write or ping). Reads only: safe on `mcp --read-only`.
 */
export class GetSendPolicyUseCase {
  private readonly rows: ConversationPolicyRepository;
  private readonly defaults: SendPolicyDefaultRepository;

  constructor(db: Db) {
    this.rows = new ConversationPolicyRepository(db);
    this.defaults = new SendPolicyDefaultRepository(db);
  }

  execute(key: ConversationPolicyKey): SendPolicy {
    return SendPolicyRuleService.effective(this.defaults.get(key.accountId), this.rows.get(key), key.threadType);
  }

  /** The version of a conversation's own row, or null when it has none (the page sends it back with a change). */
  rowVersion(key: ConversationPolicyKey): number | null {
    return this.rows.get(key)?.version ?? null;
  }

  /** Every own row's version, by `accountId:threadType:zaloThreadId`. */
  rowVersions(): Map<string, number> {
    return new Map(this.rows.list(null).map((r) => [`${r.accountId}:${r.threadType}:${r.zaloThreadId}`, r.version]));
  }

  /** One account's policies with two queries, for a list of its conversations. */
  forAccount(accountId: number): (threadType: ThreadType, zaloThreadId: string) => SendPolicy {
    const d = this.defaults.get(accountId);
    const byThread = new Map(this.rows.list(accountId).map((r) => [`${r.threadType}:${r.zaloThreadId}`, r]));
    return (threadType, zaloThreadId) => SendPolicyRuleService.effective(d, byThread.get(`${threadType}:${zaloThreadId}`) ?? null, threadType);
  }
}
