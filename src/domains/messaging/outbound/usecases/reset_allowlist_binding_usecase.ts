import type { Db } from "../../../../core/database/database_adapter.ts";
import { AllowlistBindingRepository } from "../adapters/allowlist_binding_repository.ts";

/** Forget one name binding (or all, with null): the next write binds the name again. Owner-only (CLI). */
function execute(db: Db, entry: string | null): number {
  return new AllowlistBindingRepository(db).reset(entry === null ? null : entry.trim());
}

export const ResetAllowlistBindingUseCase = { execute } as const;
