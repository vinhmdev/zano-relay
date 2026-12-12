import type { Db } from "../../../../core/database/database_adapter.ts";
import { SendPolicyChangeRepository } from "../adapters/send_policy_change_repository.ts";
import type { SendPolicyChange } from "../models/send_policy_change_model.ts";

/** The history of one account's permission changes, newest first, in pages. */
export const ListSendPolicyChangesUseCase = {
  execute(db: Db, accountId: number, limit: number, beforeId: number | null): { changes: SendPolicyChange[]; nextBeforeId: number | null } {
    const rows = new SendPolicyChangeRepository(db).list(accountId, limit + 1, beforeId);
    const changes = rows.slice(0, limit);
    return { changes, nextBeforeId: rows.length > limit ? (changes.at(-1)?.id ?? null) : null };
  },
} as const;
