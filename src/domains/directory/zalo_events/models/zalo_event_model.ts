/** A non-message realtime event (group_event / friend_event). Stored in `zalo_events`. */
export interface ZaloEvent {
  category: "group" | "friend";
  eventType: string;
  act: string | null;
  zaloThreadId: string | null;
  isSelf: boolean;
  occurredAt: number;
  dedupeKey: string;
  raw: unknown;
  membership: MembershipChange[];
  groupName: string | null;
}

/** A group membership change carried by a group event. */
export interface MembershipChange {
  zaloGroupId: string;
  zaloUid: string;
  displayName: string | null;
  avatarUrl: string | null;
  change: "join" | "leave" | "promote" | "demote";
}
