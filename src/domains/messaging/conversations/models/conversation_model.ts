import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";

/** A 1-1 or group thread as shown to people and agents. Stored in `conversations`. */
export interface Conversation {
  id: number;
  accountId: number;
  threadType: ThreadType;
  zaloThreadId: string;
  /** conversation title, else the contact's or group's name, else the Zalo id */
  name: string;
  contactId: number | null;
  groupId: number | null;
  lastMessageAt: number | null;
}
