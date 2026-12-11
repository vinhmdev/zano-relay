import type { ContactSource } from "./contact_model.ts";

/** A contact as read back from `users` (canonical noun: contact). */
export interface StoredContact {
  id: number;
  zaloUid: string;
  /** display name, else Zalo name, else username, else the uid */
  name: string;
  zaloName: string | null;
  username: string | null;
  phoneNumber: string | null;
  isFriend: boolean;
  isBlocked: boolean;
  source: ContactSource;
  updatedAt: number;
}
