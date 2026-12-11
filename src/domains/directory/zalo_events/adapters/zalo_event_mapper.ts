import { createHash } from "node:crypto";
import { TimeService } from "../../../../core/time/time_service.ts";
import { ValueTextService } from "../../../../core/text/value_text_service.ts";
import type { FriendEvent, GroupEvent } from "../../../../shared/zalo/zalo_client_model.ts";
import type { MembershipChange, ZaloEvent } from "../models/zalo_event_model.ts";

const { asText, nonEmptyText } = ValueTextService;
const toInt = TimeService.toInt;

const hash = (v: unknown): string => createHash("sha256").update(JSON.stringify(v)).digest("hex");

const MEMBERSHIP: Record<string, MembershipChange["change"]> = {
  join: "join",
  leave: "leave",
  remove_member: "leave",
  block_member: "leave",
  add_admin: "promote",
  remove_admin: "demote",
};

function fromGroupEvent(e: GroupEvent, receivedAt: number = Date.now()): ZaloEvent {
  const data = e.data as unknown as Record<string, unknown>;
  const time = toInt(data.time);
  const membership: MembershipChange[] = [];
  const change = MEMBERSHIP[e.type];
  let groupName: string | null = null;
  if ("updateMembers" in data && Array.isArray(data.updateMembers)) {
    if (change) {
      for (const m of data.updateMembers as unknown[]) {
        if (m && typeof m === "object" && "id" in m) {
          const mm = m as { id: unknown; dName?: unknown; avatar?: unknown };
          membership.push({
            zaloGroupId: e.threadId,
            zaloUid: asText(mm.id) ?? "",
            displayName: nonEmptyText(mm.dName),
            avatarUrl: nonEmptyText(mm.avatar),
            change,
          });
        }
      }
    }
  }
  const eventType: string = e.type;
  if (eventType === "update" && typeof data.groupName === "string") groupName = data.groupName;
  return {
    category: "group",
    eventType: e.type,
    act: e.act ?? null,
    zaloThreadId: e.threadId ?? null,
    isSelf: e.isSelf,
    occurredAt: time ?? receivedAt,
    // events without a server time get the receive time in their key, so a repeated
    // action later (e.g. leave, re-join, leave) is not collapsed into one row
    dedupeKey: hash({ c: "group", t: e.type, a: e.act, d: e.data, r: time === null ? receivedAt : null }),
    raw: e.data,
    membership,
    groupName,
  };
}

const FRIEND_EVENT_NAMES = [
  "add", "remove", "request", "undo_request", "reject_request", "seen_friend_request",
  "block", "unblock", "block_call", "unblock_call", "pin_unpin", "pin_create", "unknown",
];

function fromFriendEvent(e: FriendEvent, receivedAt: number = Date.now()): ZaloEvent {
  return {
    category: "friend",
    eventType: FRIEND_EVENT_NAMES[e.type] ?? `type_${String(e.type)}`,
    act: null,
    zaloThreadId: e.threadId ?? null,
    isSelf: e.isSelf,
    occurredAt: receivedAt,
    dedupeKey: hash({ c: "friend", t: e.type, d: e.data, r: receivedAt }),
    raw: e.data,
    membership: [],
    groupName: null,
  };
}

export const ZaloEventMapper = { fromGroupEvent, fromFriendEvent } as const;
