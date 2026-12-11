/** A Zalo user this account knows (friend, group member, or someone who sent a message). Stored in `users`. */
export interface Contact {
  zaloUid: string;
  displayName: string | null;
  zaloName: string | null;
  username: string | null;
  phoneNumber: string | null;
  avatarUrl: string | null;
  gender: number | null;
  dob: number | null;
  sdob: string | null;
  statusText: string | null;
  globalId: string | null;
  isFriend: boolean | null; // null = unknown, keep existing value
  isBlocked: boolean | null;
  source: ContactSource;
  raw: unknown;
}

/** Where a contact row came from; `self` is the account itself. */
export type ContactSource = "self" | "friend" | "group_member" | "message";
