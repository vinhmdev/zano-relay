/** A Zalo group chat the account is (or was) in. Stored in `chat_groups`. */
export interface Group {
  zaloGroupId: string;
  name: string | null;
  description: string | null;
  groupType: number | null;
  creatorUid: string | null;
  avatarUrl: string | null;
  totalMember: number | null;
  version: string | null;
  createdTime: number | null;
  raw: unknown;
}
