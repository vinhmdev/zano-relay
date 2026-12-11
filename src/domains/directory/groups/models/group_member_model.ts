/** A contact's membership in a group, as listed by getGroupInfo. Stored in `group_members`. */
export interface GroupMember {
  zaloUid: string;
  displayName: string | null;
  zaloName: string | null;
  avatarUrl: string | null;
  role: GroupMemberRole;
}

export type GroupMemberRole = "owner" | "admin" | "member";
