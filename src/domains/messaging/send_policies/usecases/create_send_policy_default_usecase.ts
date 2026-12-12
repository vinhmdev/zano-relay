import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { ConversationPolicyRepository } from "../adapters/conversation_policy_repository.ts";
import { SendPolicyChangeRepository } from "../adapters/send_policy_change_repository.ts";
import { SendPolicyDefaultRepository } from "../adapters/send_policy_default_repository.ts";
import type { ConversationPolicyKey } from "../models/conversation_policy_model.ts";
import { BUILT_IN_SEND_POLICY_DEFAULT } from "../models/send_policy_model.ts";

export interface CreateSendPolicyDefaultInput {
  accountId: number;
  /** sha256 of the allowlist entries, null when the config had none */
  allowlistImportHash: string | null;
  /** the conversations send.allowlist allowed, with their names for the history */
  allowed: Array<{ key: ConversationPolicyKey; targetLabel: string }>;
}

/**
 * The one-time import of config `send.allowlist` for one account (ADR-0007 §4): the defaults row with the built-in
 * defaults and the import hash, and an `auto_send` row for each allowed conversation (a group gets trigger
 * `needs_answer`, so it still pings on every message as before; without a tag of the owner an agent may then only draft).
 * A conversation that already has its own row keeps it. All in one transaction; false when the account already had its
 * defaults (another process imported first).
 */
export class CreateSendPolicyDefaultUseCase {
  private readonly db: Db;
  private readonly defaults: SendPolicyDefaultRepository;
  private readonly rows: ConversationPolicyRepository;
  private readonly history: SendPolicyChangeRepository;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.defaults = new SendPolicyDefaultRepository(db, now);
    this.rows = new ConversationPolicyRepository(db, now);
    this.history = new SendPolicyChangeRepository(db, now);
  }

  execute(input: CreateSendPolicyDefaultInput): boolean {
    return DatabaseAdapter.transaction(this.db, () => {
      if (this.defaults.get(input.accountId)) return false;
      const d = BUILT_IN_SEND_POLICY_DEFAULT;
      this.defaults.insert({ accountId: input.accountId, userMode: d.userMode, groupMode: d.groupMode, groupTrigger: d.groupTrigger, allowlistImportHash: input.allowlistImportHash }, "import");
      this.history.insert({
        accountId: input.accountId, subject: "send_policy_defaults", threadType: null, zaloThreadId: null, targetLabel: null, before: null,
        after: { default_user_mode: d.userMode, default_group_mode: d.groupMode, default_group_trigger: d.groupTrigger, allowlist_entries: input.allowed.length },
        changedBy: "import",
      });
      for (const { key, targetLabel } of input.allowed) {
        if (this.rows.get(key)) continue;
        const groupTrigger = key.threadType === "group" ? "needs_answer" : null;
        this.rows.insert(key, { mode: "auto_send", groupTrigger, isHiddenFromMcp: false }, "import");
        this.history.insert({
          accountId: key.accountId, subject: "conversation_policy", threadType: key.threadType, zaloThreadId: key.zaloThreadId, targetLabel,
          before: null, after: { mode: "auto_send", group_trigger: groupTrigger, is_hidden_from_mcp: false }, changedBy: "import",
        });
      }
      return true;
    });
  }
}
