/** The phone's status as the sync protocol reports it (zca-js SyncDeviceStatus 1–10), in contract words. */
export type PhoneSyncPhoneStatus =
  | "active" | "idle" | "waiting_confirm" | "confirmed" | "confirmed_without_prompt"
  | "rejected" | "cancelled" | "busy" | "low_storage" | "logged_out";

/** waiting_phone → receiving → resolving_ids → saving (ADR-0009). */
export type PhoneSyncStage = "waiting_phone" | "receiving" | "resolving_ids" | "saving";

/** Where one phone sync stands (contract PhoneSyncProgress, ADR-0009); shown as CLI lines and on the config page. */
export interface PhoneSyncProgress {
  stage: PhoneSyncStage;
  phoneStatus: PhoneSyncPhoneStatus | null;
  /** conversations with messages in the range; null until the phone sends the list */
  conversationsTotal: number | null;
  conversationsReceived: number;
  messagesReceived: number;
  /** id lookups done (api.decryptGlobalID, one per ≤50 ids), each paced by the account's shared pacer */
  idLookups: number;
  updatedAt: number;
}
