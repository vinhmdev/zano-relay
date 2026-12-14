import type { Db } from "../../../../core/database/database_adapter.ts";
import { SqlValueService } from "../../../../core/database/sql_value_service.ts";
import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import type { ConversationPolicy, ConversationPolicyKey } from "../models/conversation_policy_model.ts";
import type { GroupTrigger, SendMode, SendPolicyChanger } from "../models/send_policy_model.ts";

type Row = Record<string, unknown>;

const toPolicy = (r: Row): ConversationPolicy => ({
  id: Number(r.id), accountId: Number(r.account_id), threadType: String(r.thread_type) as ThreadType, zaloThreadId: String(r.zalo_thread_id),
  mode: SqlValueService.textOrNull(r.mode) as SendMode | null, groupTrigger: SqlValueService.textOrNull(r.group_trigger) as GroupTrigger | null,
  isHiddenFromMcp: Number(r.is_hidden_from_mcp) === 1, version: Number(r.version), updatedAt: Number(r.updated_at),
  updatedBy: String(r.updated_by) as SendPolicyChanger,
});

/** The values a write stores; version and updated_at come from the repository. */
export interface ConversationPolicyValues {
  mode: SendMode | null;
  groupTrigger: GroupTrigger | null;
  isHiddenFromMcp: boolean;
}

/** Table `conversation_policies`: each conversation's own send mode, group trigger and "Ẩn khỏi agent" flag. */
export class ConversationPolicyRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  get(key: ConversationPolicyKey): ConversationPolicy | null {
    const r = this.db.prepare("SELECT * FROM conversation_policies WHERE account_id = ? AND thread_type = ? AND zalo_thread_id = ?")
      .get(key.accountId, key.threadType, key.zaloThreadId) as Row | undefined;
    return r ? toPolicy(r) : null;
  }

  /** Every row of one account (null: every account). */
  list(accountId: number | null): ConversationPolicy[] {
    const rows = accountId === null
      ? this.db.prepare("SELECT * FROM conversation_policies ORDER BY id").all()
      : this.db.prepare("SELECT * FROM conversation_policies WHERE account_id = ? ORDER BY id").all(accountId);
    return (rows as Row[]).map(toPolicy);
  }

  /** The conversations hidden from agents, of every account. */
  listHidden(): ConversationPolicy[] {
    return (this.db.prepare("SELECT * FROM conversation_policies WHERE is_hidden_from_mcp = 1").all() as Row[]).map(toPolicy);
  }

  /**
   * A new row starts above every version this conversation had before (each change wrote one history row), so a tab
   * still holding the version of a row that was reset and created again cannot overwrite the new row.
   */
  insert(key: ConversationPolicyKey, v: ConversationPolicyValues, by: SendPolicyChanger): ConversationPolicy {
    this.db.prepare(`INSERT INTO conversation_policies (account_id, thread_type, zalo_thread_id, mode, group_trigger, is_hidden_from_mcp, version, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, 1 + (SELECT COUNT(*) FROM send_policy_changes
        WHERE account_id = ? AND subject = 'conversation_policy' AND thread_type = ? AND zalo_thread_id = ?), ?, ?)`)
      .run(key.accountId, key.threadType, key.zaloThreadId, v.mode, v.groupTrigger, v.isHiddenFromMcp ? 1 : 0,
        key.accountId, key.threadType, key.zaloThreadId, this.now(), by);
    const row = this.get(key);
    if (!row) throw new Error("conversation_policies: hàng vừa ghi không đọc lại được");
    return row;
  }

  /** Set the values when the row still has `version`; false when another writer changed it first. */
  update(id: number, version: number, v: ConversationPolicyValues, by: SendPolicyChanger): boolean {
    const r = this.db.prepare(`UPDATE conversation_policies SET mode = ?, group_trigger = ?, is_hidden_from_mcp = ?, version = version + 1, updated_at = ?, updated_by = ?
      WHERE id = ? AND version = ?`).run(v.mode, v.groupTrigger, v.isHiddenFromMcp ? 1 : 0, this.now(), by, id, version);
    return Number(r.changes) === 1;
  }

  delete(id: number, version: number): boolean {
    return Number(this.db.prepare("DELETE FROM conversation_policies WHERE id = ? AND version = ?").run(id, version).changes) === 1;
  }
}
