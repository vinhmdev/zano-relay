/** sync/sync_state: resumable checkpoints of sync and listener. Owns table `sync_state`. */
export type { SyncState } from "./models/sync_state_model.ts";
export { SyncStateRepository } from "./adapters/sync_state_repository.ts";

export const SYNC_STATE_OWNED_TABLES = ["sync_state"] as const;
