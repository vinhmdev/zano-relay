import { TimeService } from "../../../../core/time/time_service.ts";
import { ValueTextService } from "../../../../core/text/value_text_service.ts";
import type { GroupInfoWithMembers } from "../../../../shared/zalo/zalo_client_model.ts";
import type { Group } from "../models/group_model.ts";
import type { GroupMember } from "../models/group_member_model.ts";

const s = ValueTextService.nonEmptyText;
const toInt = TimeService.toInt;

/** zca-js `GroupInfo` (getGroupInfo().gridInfoMap[id]) → group + member list with roles. */
function fromGroupInfo(g: GroupInfoWithMembers): { group: Group; members: GroupMember[] } {
  const admins = new Set((g.adminIds ?? []).map(String));
  const creator = s(g.creatorId);
  const roleOf = (uid: string): GroupMember["role"] => (uid === creator ? "owner" : admins.has(uid) ? "admin" : "member");
  const byId = new Map<string, GroupMember>();
  for (const m of g.currentMems ?? []) {
    const uid = String(m.id);
    byId.set(uid, { zaloUid: uid, displayName: s(m.dName), zaloName: s(m.zaloName), avatarUrl: s(m.avatar), role: roleOf(uid) });
  }
  // memVerList entries look like "<uid>_<version>"; memberIds is often empty for large groups.
  const ids = new Set<string>([...(g.memberIds ?? []).map(String), ...(g.memVerList ?? []).map((v) => String(v).replace(/_\d+$/, ""))]);
  for (const uid of ids) {
    if (!byId.has(uid)) byId.set(uid, { zaloUid: uid, displayName: null, zaloName: null, avatarUrl: null, role: roleOf(uid) });
  }
  return {
    group: {
      zaloGroupId: String(g.groupId),
      name: s(g.name),
      description: s(g.desc),
      groupType: toInt(g.type),
      creatorUid: creator,
      avatarUrl: s(g.fullAvt) ?? s(g.avt),
      totalMember: toInt(g.totalMember),
      version: s(g.version),
      createdTime: toInt(g.createdTime),
      raw: { ...g, currentMems: undefined, memVerList: undefined, memberIds: undefined },
    },
    members: [...byId.values()],
  };
}

export const GroupMapper = { fromGroupInfo } as const;
