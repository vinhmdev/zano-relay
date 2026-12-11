import type { Db } from "../../../../core/database/database_adapter.ts";
import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import type { AllowlistBinding } from "../models/allowlist_binding_model.ts";

type Row = Record<string, unknown>;

const toBinding = (r: Row): AllowlistBinding => ({
  entry: String(r.entry), accountId: Number(r.account_id), threadType: String(r.thread_type) as ThreadType,
  zaloThreadId: String(r.zalo_thread_id), boundName: String(r.bound_name), boundAt: Number(r.bound_at),
});

/** Owns `allowlist_bindings`: allowlist name entries frozen to a Zalo thread id, shared by every process. */
export class AllowlistBindingRepository {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  get(entry: string): AllowlistBinding | null {
    const r = this.db.prepare("SELECT * FROM allowlist_bindings WHERE entry = ?").get(entry) as Row | undefined;
    return r ? toBinding(r) : null;
  }

  list(): AllowlistBinding[] {
    return (this.db.prepare("SELECT * FROM allowlist_bindings ORDER BY entry").all() as Row[]).map(toBinding);
  }

  /** Bind `b.entry` unless another process bound it first; returns the binding that is stored. */
  bind(b: AllowlistBinding): AllowlistBinding {
    this.db.prepare(`
      INSERT INTO allowlist_bindings (entry, account_id, thread_type, zalo_thread_id, bound_name, bound_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (entry) DO NOTHING`).run(b.entry, b.accountId, b.threadType, b.zaloThreadId, b.boundName, b.boundAt);
    return this.get(b.entry) ?? b;
  }

  /** Delete one binding, or all when `entry` is null; returns how many were deleted. */
  reset(entry: string | null): number {
    const r = entry === null
      ? this.db.prepare("DELETE FROM allowlist_bindings").run()
      : this.db.prepare("DELETE FROM allowlist_bindings WHERE entry = ?").run(entry);
    return Number(r.changes);
  }
}
