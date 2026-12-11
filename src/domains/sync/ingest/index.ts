/** sync/ingest: writes mapped Zalo payloads through each owner's repository (no tables of its own). */
export type { IngestCounters } from "./models/ingest_counters_model.ts";
export type { NewMessage } from "./models/new_message_model.ts";
export { IngestPayloadUseCase, type IngestHooks } from "./usecases/ingest_payload_usecase.ts";
