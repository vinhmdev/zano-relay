/** directory/zalo_events: group and friend events from the listener. Owns table `zalo_events`. */
export type { ZaloEvent } from "./models/zalo_event_model.ts";
export { ZaloEventMapper } from "./adapters/zalo_event_mapper.ts";
export { ZaloEventRepository } from "./adapters/zalo_event_repository.ts";

export const ZALO_EVENTS_OWNED_TABLES = ["zalo_events"] as const;
