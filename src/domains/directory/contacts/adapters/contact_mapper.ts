import { TimeService } from "../../../../core/time/time_service.ts";
import { ValueTextService } from "../../../../core/text/value_text_service.ts";
import type { GroupMemberProfile, ZaloUser } from "../../../../shared/zalo/zalo_client_model.ts";
import type { Contact, ContactSource } from "../models/contact_model.ts";

const s = ValueTextService.nonEmptyText;
const toInt = TimeService.toInt;

/** zca-js `User` (getAllFriends / fetchAccountInfo) → contact. */
function fromUser(u: ZaloUser, source: ContactSource): Contact {
  return {
    zaloUid: String(u.userId),
    displayName: s(u.displayName),
    zaloName: s(u.zaloName),
    username: s(u.username),
    phoneNumber: s(u.phoneNumber),
    avatarUrl: s(u.avatar),
    gender: toInt(u.gender),
    dob: toInt(u.dob),
    sdob: s(u.sdob),
    statusText: s(u.status),
    globalId: s(u.globalId),
    isFriend: source === "friend" ? true : u.isFr === undefined ? null : u.isFr === 1,
    isBlocked: u.isBlocked === undefined ? null : u.isBlocked === 1,
    source,
    raw: u,
  };
}

/** zca-js `GroupMemberProfile` (getGroupMembersInfo) → contact. */
function fromGroupMemberProfile(p: GroupMemberProfile): Contact {
  return {
    zaloUid: String(p.id).replace(/_0$/, ""),
    displayName: s(p.displayName),
    zaloName: s(p.zaloName),
    username: null,
    phoneNumber: null,
    avatarUrl: s(p.avatar),
    gender: null,
    dob: null,
    sdob: null,
    statusText: null,
    globalId: s(p.globalId),
    isFriend: null,
    isBlocked: null,
    source: "group_member",
    raw: p,
  };
}

export const ContactMapper = { fromUser, fromGroupMemberProfile } as const;
