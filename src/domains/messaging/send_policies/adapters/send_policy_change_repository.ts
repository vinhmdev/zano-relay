import type { Db } from "../../../../core/database/database_adapter.ts";
import { SqlValueService } from "../../../../core/database/sql_value_service.ts";
import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import type { SendPolicyChange } from "../models/send_policy_change_model.ts";
import type { SendPolicyChanger } from "../models/send_policy_model.ts";

type Row = Record<string, unknown>;
const { textOrNull } = SqlValueService;

const parseJson = (v: unknown): Record<string, unknown> | null => {
  if (typeof v !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(v);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
};

const toChange = (r: Row): SendPolicyChange => ({
  id: Number(r.id), accountId: Number(r.account_id), subject: String(r.subject) as SendPolicyChange["subject"],
  threadType: textOrNull(r.thread_type) as ThreadType | null, zaloThreadId: textOrNull(r.zalo_thread_id), targetLabel: textOrNull(r.target_label),
  before: parseJson(r.before_json), after: parseJson(r.after_json), changedBy: String(r.changed_by) as SendPolicyChanger, changedAt: Number(r.changed_at),
});

/** Table `send_policy_changes`: the append-only history of every permission change. */
export class SendPolicyChangeRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  insert(c: Omit<SendPolicyChange, "id" | "changedAt">): number {
    const r = this.db.prepare(`INSERT INTO send_policy_changes (account_id, subject, thread_type, zalo_thread_id, target_label, before_json, after_json, changed_by, changed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(c.accountId, c.subject, c.threadType, c.zaloThreadId, c.targetLabel,
      c.before === null ? null : JSON.stringify(c.before), c.after === null ? null : JSON.stringify(c.after), c.changedBy, this.now());
    return Number(r.lastInsertRowid);
  }

  /** Newest first; `beforeId` continues after the last row of the previous page. */
  list(accountId: number, limit: number, beforeId: number | null): SendPolicyChange[] {
    const rows = beforeId === null
      ? this.db.prepare("SELECT * FROM send_policy_changes WHERE account_id = ? ORDER BY id DESC LIMIT ?").all(accountId, limit)
      : this.db.prepare("SELECT * FROM send_policy_changes WHERE account_id = ? AND id < ? ORDER BY id DESC LIMIT ?").all(accountId, beforeId, limit);
    return (rows as Row[]).map(toChange);
  }
}
