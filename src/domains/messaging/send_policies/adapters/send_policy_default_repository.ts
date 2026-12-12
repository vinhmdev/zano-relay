import type { Db } from "../../../../core/database/database_adapter.ts";
import { SqlValueService } from "../../../../core/database/sql_value_service.ts";
import type { SendPolicyDefault } from "../models/send_policy_default_model.ts";
import type { GroupTrigger, SendMode, SendPolicyChanger } from "../models/send_policy_model.ts";

type Row = Record<string, unknown>;

const toDefault = (r: Row): SendPolicyDefault => ({
  accountId: Number(r.account_id), userMode: String(r.default_user_mode) as SendMode, groupMode: String(r.default_group_mode) as SendMode,
  groupTrigger: String(r.default_group_trigger) as GroupTrigger, allowlistImportHash: SqlValueService.textOrNull(r.allowlist_import_hash),
  allowlistImportedAt: Number(r.allowlist_imported_at), version: Number(r.version), updatedAt: Number(r.updated_at),
  updatedBy: String(r.updated_by) as SendPolicyChanger,
});

/** Table `send_policy_defaults`: one row per account, made by the one-time import of `send.allowlist`. */
export class SendPolicyDefaultRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  get(accountId: number): SendPolicyDefault | null {
    const r = this.db.prepare("SELECT * FROM send_policy_defaults WHERE account_id = ?").get(accountId) as Row | undefined;
    return r ? toDefault(r) : null;
  }

  insert(d: Pick<SendPolicyDefault, "accountId" | "userMode" | "groupMode" | "groupTrigger" | "allowlistImportHash">, by: SendPolicyChanger): void {
    const t = this.now();
    this.db.prepare(`INSERT INTO send_policy_defaults (account_id, default_user_mode, default_group_mode, default_group_trigger, allowlist_import_hash,
      allowlist_imported_at, version, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`)
      .run(d.accountId, d.userMode, d.groupMode, d.groupTrigger, d.allowlistImportHash, t, t, by);
  }

  /** Set the defaults when the row still has `version`; false when another writer changed it first. */
  update(accountId: number, version: number, d: Pick<SendPolicyDefault, "userMode" | "groupMode" | "groupTrigger">, by: SendPolicyChanger): boolean {
    const r = this.db.prepare(`UPDATE send_policy_defaults SET default_user_mode = ?, default_group_mode = ?, default_group_trigger = ?,
      version = version + 1, updated_at = ?, updated_by = ? WHERE account_id = ? AND version = ?`)
      .run(d.userMode, d.groupMode, d.groupTrigger, this.now(), by, accountId, version);
    return Number(r.changes) === 1;
  }
}
