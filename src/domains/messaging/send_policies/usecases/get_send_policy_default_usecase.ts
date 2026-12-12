import type { Db } from "../../../../core/database/database_adapter.ts";
import { SendPolicyDefaultRepository } from "../adapters/send_policy_default_repository.ts";
import type { SendPolicyDefault } from "../models/send_policy_default_model.ts";

/** One account's defaults row, or null before the one-time import made it (the built-in defaults apply meanwhile). */
export const GetSendPolicyDefaultUseCase = {
  execute: (db: Db, accountId: number): SendPolicyDefault | null => new SendPolicyDefaultRepository(db).get(accountId),
} as const;
