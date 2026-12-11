import type { Db } from "../../../../core/database/database_adapter.ts";
import { AccountRepository } from "../adapters/account_repository.ts";
import type { Account } from "../models/account_model.ts";

/** Accounts in this database, most recently logged in first. */
function execute(db: Db): Account[] {
  return new AccountRepository(db).listAccounts();
}

export const ListAccountsUseCase = { execute } as const;
