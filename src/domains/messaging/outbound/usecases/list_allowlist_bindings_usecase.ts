import type { Db } from "../../../../core/database/database_adapter.ts";
import { AllowlistBindingRepository } from "../adapters/allowlist_binding_repository.ts";
import type { AllowlistBinding } from "../models/allowlist_binding_model.ts";
import { SendPolicyService } from "../services/send_policy_service.ts";

/** One `send.allowlist` entry and what it matches now. */
export interface AllowlistEntryStatus {
  entry: string;
  kind: "zalo_thread_id" | "name";
  /** the frozen binding of a name entry; null while it is not bound yet */
  binding: AllowlistBinding | null;
}

/**
 * Every entry of the configured allowlist with its binding, plus bindings left over from entries no
 * longer in the config (they match nothing; `allowlist --reset` removes them).
 */
function execute(db: Db, allowlist: readonly string[]): { entries: AllowlistEntryStatus[]; unused: AllowlistBinding[] } {
  const bindings = new AllowlistBindingRepository(db).list();
  const byEntry = new Map(bindings.map((b) => [b.entry, b]));
  const entries = allowlist.map(SendPolicyService.parseEntry).flatMap((e) => e === null ? [] : [{
    entry: e.raw,
    kind: e.kind === "id" ? "zalo_thread_id" as const : "name" as const,
    binding: e.kind === "name" ? byEntry.get(e.raw) ?? null : null,
  }]);
  const configured = new Set(entries.map((e) => e.entry));
  return { entries, unused: bindings.filter((b) => !configured.has(b.entry)) };
}

export const ListAllowlistBindingsUseCase = { execute } as const;
