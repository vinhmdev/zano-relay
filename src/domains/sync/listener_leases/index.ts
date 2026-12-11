/**
 * sync/listener_leases: who owns the account's single Zalo web listener. Owns table `listener_leases`.
 * Taken by `listen`, `daemon` and `sync --phone-sync` before opening a websocket; stdio MCP never takes it.
 */
export type { ListenerHolder, ListenerLease } from "./models/listener_lease_model.ts";
export { LEASE_HEARTBEAT_MS, ListenerLeaseRepository } from "./adapters/listener_lease_repository.ts";

export const LISTENER_LEASES_OWNED_TABLES = ["listener_leases"] as const;
