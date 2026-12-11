import type { GroupMemberRole } from "./group_member_model.ts";

/** A group as read back from `chat_groups` (canonical noun: group). */
export interface StoredGroup {
  id: number;
  zaloGroupId: string;
  name: string;
  description: string | null;
  totalMember: number | null;
  /** false once this account has left the group */
  isMember: boolean;
}

/** One member row of a group, with the contact's name (read-only join with `users`). */
export interface StoredGroupMember {
  contactId: number;
  zaloUid: string;
  name: string;
  role: GroupMemberRole;
  isActive: boolean;
}

/** A group one contact is an active member of, with that contact's role in it. */
export interface StoredContactGroup {
  group: StoredGroup;
  role: GroupMemberRole;
}
