import type { Account } from "../../../identity/account/index.ts";
import type { ListenerLease } from "../../listener_leases/index.ts";
import type { SyncState } from "../../sync_state/index.ts";

/** Where syncing stands for one account: its sync states and its listener lease. */
export interface AccountSyncStatus {
  account: Account;
  /** live owner of the account's web listener, or null when nobody listens */
  listenerLease: ListenerLease | null;
  syncStates: SyncState[];
}
