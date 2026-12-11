/** Who may hold the account's single Zalo web listener (one websocket per account). */
export type ListenerHolderKind = "listen" | "daemon" | "phone_sync";

/** The process that owns the account's listener right now. Stored in `listener_leases`. */
export interface ListenerLease {
  accountId: number;
  holderId: string;
  holderKind: ListenerHolderKind;
  pid: number;
  hostname: string;
  acquiredAt: number;
  heartbeatAt: number;
}

/** Identity of a process asking for the lease. */
export interface ListenerHolder {
  holderId: string;
  holderKind: ListenerHolderKind;
  pid: number;
  hostname: string;
}

export type ListenerLeaseResult =
  | { acquired: true; lease: ListenerLease; tookOverFrom: ListenerLease | null }
  | { acquired: false; owner: ListenerLease };
