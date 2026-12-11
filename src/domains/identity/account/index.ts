/** identity/account: the logged-in Zalo account. Owns table `accounts`. */
export type { Account } from "./models/account_model.ts";
export { SaveAccountUseCase } from "./usecases/save_account_usecase.ts";
export { ListAccountsUseCase } from "./usecases/list_accounts_usecase.ts";

export const ACCOUNT_OWNED_TABLES = ["accounts"] as const;
