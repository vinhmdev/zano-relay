/**
 * Realistic zca-js 2.4.0 payloads. Every builder returns the exact type zca-js declares
 * (via src/shared/zalo/zalo_client_model.ts, or straight from zca-js for the few types only tests
 * need), so `tsc` fails if a fixture drifts from the real definitions. Objects mimic what the zca-js model constructors produce (e.g.
 * UserMessage sets threadId and replaces uidFrom "0" with the own id).
 */
import type {
  FriendEvent,
  GetCloudMessageResponse,
  GroupEvent,
  GroupInfoWithMembers,
  GroupMemberProfile,
  ZaloReaction,
  SyncMessagesResponse,
  TAttachmentContent,
  TQuote,
  ZaloUndo,
  ZaloUser,
} from "../../src/shared/zalo/zalo_client_model.ts";
import type { GroupMessage, TGroupEventBase, TGroupMessage, TMessage, UserMessage } from "zca-js";

export const OWN_ID = "7001000000000000001";
export const FRIEND_A = "7001000000000000101"; // Nguyễn Văn Đạt
export const FRIEND_B = "7001000000000000102"; // Trần Thị Bích
export const STRANGER = "7001000000000000909";
export const GROUP_ID = "4001000000000000501";
export const GROUP_2 = "4001000000000000502";
export const T0 = Date.UTC(2026, 11, 1, 1, 0, 0); // 2026-12-01T01:00:00Z

export function user(id: string, displayName: string, extra: Partial<ZaloUser> = {}): ZaloUser {
  return {
    userId: id, username: "", displayName, zaloName: displayName, avatar: `https://s120-ava-talk.zadn.vn/${id}.jpg`,
    bgavatar: "", cover: "", gender: 0, dob: 0, sdob: "", status: "", phoneNumber: "",
    isFr: 1, isBlocked: 0, lastActionTime: 0, lastUpdateTime: 0, isActive: 1, key: 0, type: 0,
    isActivePC: 0, isActiveWeb: 0, isValid: 1, userKey: "", accountStatus: 0, oaInfo: null, user_mode: 0,
    globalId: `G${id}`, bizPkg: { label: null, pkgId: 0 }, createdTs: 0, oa_status: null, ...extra,
  } satisfies ZaloUser;
}

export const SELF_PROFILE = user(OWN_ID, "Chủ Tài Khoản", { phoneNumber: "84900000000", isFr: 0 });
export const FRIENDS: ZaloUser[] = [user(FRIEND_A, "Nguyễn Văn Đạt"), user(FRIEND_B, "Trần Thị Bích")];

export function groupInfo(id: string, name: string, members: string[], extra: Partial<GroupInfoWithMembers> = {}): GroupInfoWithMembers {
  return {
    groupId: id, name, desc: "Nhóm gia đình", type: 1, creatorId: OWN_ID, version: "3",
    avt: "", fullAvt: `https://g-ava.zadn.vn/${id}.jpg`, memberIds: [], adminIds: [FRIEND_A],
    currentMems: [], updateMems: [], admins: [], hasMoreMember: 0, subType: 0,
    totalMember: members.length, maxMember: 1000,
    setting: { blockName: 0, signAdminMsg: 0, addMemberOnly: 0, setTopicOnly: 0, enableMsgHistory: 1, joinAppr: 0, lockCreatePost: 0, lockCreatePoll: 0, lockSendMsg: 0, lockViewMember: 0, bannFeature: 0, dirtyMedia: 0, banDuration: 0 },
    createdTime: T0 - 86_400_000 * 365, visibility: 0, globalId: `GG${id}`, e2ee: 0, extraInfo: { enable_media_store: 1 },
    memVerList: members.map((m) => `${m}_0`),
    ...extra,
  };
}

export const GROUPS: Record<string, GroupInfoWithMembers> = {
  [GROUP_ID]: groupInfo(GROUP_ID, "Gia đình 🏡", [OWN_ID, FRIEND_A, STRANGER]),
  [GROUP_2]: groupInfo(GROUP_2, "Đội bóng", [OWN_ID, FRIEND_B], { creatorId: FRIEND_B, adminIds: [] }),
};

export const MEMBER_PROFILES: Record<string, GroupMemberProfile> = {
  [STRANGER]: { id: `${STRANGER}_0`, displayName: "Lê Khách", zaloName: "Lê Khách", avatar: "", accountStatus: 0, type: 0, lastUpdateTime: 0, globalId: "GX" },
};

function base(id: string, partial: Partial<TMessage>): TMessage {
  return {
    actionId: `a${id}`, msgId: id, cliMsgId: `c${id}`, msgType: "webchat", uidFrom: FRIEND_A, idTo: OWN_ID,
    dName: "Nguyễn Văn Đạt", ts: String(T0), status: 1, content: "", notify: "1", ttl: 0, userId: "0", uin: "0",
    topOut: "0", topOutTimeOut: "0", topOutImprTimeOut: "0", propertyExt: undefined,
    paramsExt: { countUnread: 1, containType: 0, platformType: 1 }, cmd: 501, st: 3, at: 0, realMsgId: "0",
    quote: undefined, ...partial,
  };
}

/** Same post-processing as zca-js `new UserMessage(uid, data)`. */
export function userMsg(id: string, partial: Partial<TMessage> = {}): UserMessage {
  const data = base(id, partial);
  const isSelf = data.uidFrom === "0";
  const threadId = isSelf ? data.idTo : data.uidFrom;
  if (data.idTo === "0") data.idTo = OWN_ID;
  if (data.uidFrom === "0") data.uidFrom = OWN_ID;
  return { type: 0, data, threadId, isSelf } satisfies UserMessage;
}

/** Same post-processing as zca-js `new GroupMessage(uid, data)`. */
export function groupMsg(id: string, partial: Partial<TGroupMessage> = {}): GroupMessage {
  const data: TGroupMessage = { ...base(id, { idTo: GROUP_ID, cmd: 521, ...partial }), mentions: partial.mentions };
  const isSelf = data.uidFrom === "0";
  if (isSelf) data.uidFrom = OWN_ID;
  return { type: 1, data, threadId: data.idTo, isSelf } satisfies GroupMessage;
}

const att = (p: Partial<TAttachmentContent>): TAttachmentContent => ({
  title: "", description: "", href: "", thumb: "", childnumber: 0, action: "", params: "", type: "", ...p,
});

export const MSG = {
  text: () => userMsg("8000000000001", { content: "Chào anh, hôm nay trời đẹp quá! Đi Đà Nẵng không?" }),
  selfText: () => userMsg("8000000000002", { uidFrom: "0", idTo: FRIEND_A, dName: "Chủ Tài Khoản", content: "Đi chứ, đặt vé nhé", ts: String(T0 + 60_000) }),
  sticker: () => userMsg("8000000000003", { msgType: "chat.sticker", content: { id: 21410, catId: 10442, type: 7 }, ts: String(T0 + 120_000) }),
  photo: () => userMsg("8000000000004", {
    msgType: "chat.photo", ts: String(T0 + 180_000),
    content: att({
      title: "Ảnh biển Mỹ Khê", href: "https://f21-zpc.zdn.vn/jpg/1111/photo.jpg", thumb: "https://f21-zpc.zdn.vn/thumb/1111/photo.jpg",
      params: JSON.stringify({ width: 1280, height: 960, hd: "https://f21-zpc.zdn.vn/hd/1111/photo.jpg", rawUrl: "https://f21-zpc.zdn.vn/raw/1111/photo.jpg" }),
    }),
  }),
  file: () => userMsg("8000000000005", {
    msgType: "share.file", ts: String(T0 + 240_000),
    content: att({
      title: "Hợp đồng thuê nhà.pdf", href: "https://f9-zpc.zdn.vn/2222/hop-dong.pdf",
      params: JSON.stringify({ fileSize: "248331", checksum: "9f86d081884c7d65", fileExt: "pdf", fdata: "{}", fType: 1 }),
    }),
  }),
  video: () => userMsg("8000000000006", {
    msgType: "chat.video.msg", ts: String(T0 + 300_000),
    content: att({ href: "https://video.zdn.vn/3333.mp4", thumb: "https://video.zdn.vn/3333.jpg", params: JSON.stringify({ duration: 15500, video_width: 720, video_height: 1280 }) }),
  }),
  voice: () => userMsg("8000000000007", { msgType: "chat.voice", ts: String(T0 + 360_000), content: att({ href: "https://voice.zdn.vn/4444.m4a", params: JSON.stringify({ duration: 4200 }) }) }),
  link: () => userMsg("8000000000008", {
    msgType: "chat.recommended", ts: String(T0 + 420_000),
    content: att({ title: "Thời tiết Đà Nẵng", description: "Dự báo 7 ngày", href: "https://thoitiet.vn/da-nang", thumb: "https://thoitiet.vn/og.png", action: "recommened.link" }),
  }),
  reply: () => {
    const quote: TQuote = { ownerId: FRIEND_A, cliMsgId: 18000000000001, globalMsgId: 8000000000001, cliMsgType: 1, ts: T0, msg: "Chào anh, hôm nay trời đẹp quá! Đi Đà Nẵng không?", attach: "", fromD: "Nguyễn Văn Đạt", ttl: 0 };
    return userMsg("8000000000009", { uidFrom: "0", idTo: FRIEND_A, content: "Ok, cuối tuần nhé", quote, ts: String(T0 + 480_000) });
  },
  groupText: () => groupMsg("8000000000101", {
    uidFrom: FRIEND_A, content: "@Lê Khách tối nay họp gia đình nhé", ts: String(T0 + 600_000),
    mentions: [{ uid: STRANGER, pos: 0, len: 9, type: 0 }],
  }),
  groupFromStranger: () => groupMsg("8000000000102", { uidFrom: STRANGER, dName: "Lê Khách", content: "Dạ vâng ạ", ts: String(T0 + 660_000) }),
  /** a group message that tags the owner: in a mention_only group it pings agents and anchors a reply (not seeded by default) */
  groupTagsOwner: () => groupMsg("8000000000103", {
    uidFrom: FRIEND_A, content: "@Chủ Tài Khoản tối nay anh về mấy giờ?", ts: String(T0 + 720_000),
    mentions: [{ uid: OWN_ID, pos: 0, len: 14, type: 0 }],
  }),
  /** @All (uid "-1") does not count as tagging the owner (owner answer Q5) (not seeded by default) */
  groupTagsAll: () => groupMsg("8000000000104", {
    uidFrom: STRANGER, dName: "Lê Khách", content: "@All mai nghỉ nhé", ts: String(T0 + 780_000),
    mentions: [{ uid: "-1", pos: 0, len: 4, type: 1 }],
  }),
};

export function reaction(eventId: string, targets: string[], icon = "/-heart", from = FRIEND_A, isGroup = false, threadId = FRIEND_A): ZaloReaction {
  return {
    data: {
      actionId: `r${eventId}`, msgId: eventId, cliMsgId: `c${eventId}`, msgType: "chat.reaction", uidFrom: from, idTo: isGroup ? threadId : OWN_ID,
      dName: "Nguyễn Văn Đạt",
      content: { rMsg: targets.map((t) => ({ gMsgID: t, cMsgID: `1${t}`, msgType: 1 })), rIcon: icon as ZaloReaction["data"]["content"]["rIcon"], rType: 3, source: 6 },
      ts: String(T0 + 700_000), ttl: 0,
    },
    threadId, isSelf: false, isGroup,
  } satisfies ZaloReaction;
}

export function undo(eventId: string, targetMsgId: string, targetCli: string, from = FRIEND_A, threadId = FRIEND_A, isGroup = false): ZaloUndo {
  return {
    data: {
      actionId: `u${eventId}`, msgId: eventId, cliMsgId: `c${eventId}`, msgType: "chat.undo", uidFrom: from, idTo: isGroup ? threadId : OWN_ID, dName: "",
      ts: String(T0 + 800_000), status: 1,
      content: { globalMsgId: Number(targetMsgId), cliMsgId: Number(targetCli), deleteMsg: 1, srcId: 0, destId: 0 },
      notify: "0", ttl: 0, userId: "0", uin: "0", cmd: 501, st: 3, at: 0, realMsgId: "0",
    },
    threadId, isSelf: false, isGroup,
  } satisfies ZaloUndo;
}

type BaseGroupEvent = Extract<GroupEvent, { data: TGroupEventBase }>;

export function groupEvent(type: "join" | "leave" | "add_admin" | "update", members: Array<{ id: string; dName: string }>, time = T0 + 900_000, groupName = "Gia đình 🏡"): GroupEvent {
  return {
    type: type as BaseGroupEvent["type"],
    act: type === "update" ? "update" : type,
    threadId: GROUP_ID,
    isSelf: false,
    data: {
      subType: 0, groupId: GROUP_ID, creatorId: OWN_ID, groupName, sourceId: FRIEND_A,
      updateMembers: members.map((m) => ({ id: m.id, dName: m.dName, avatar: "", type: 0, avatar_25: "" })),
      groupSetting: null, groupTopic: null, info: null, extraData: null, time: String(time), avt: null, fullAvt: null,
      isAdd: type === "join" ? 1 : 0, hideGroupInfo: 0, version: "4", groupType: 1,
    },
  } satisfies BaseGroupEvent;
}

export function friendAdd(uid: string): FriendEvent {
  return { type: 0, data: uid, threadId: uid, isSelf: false } satisfies FriendEvent;
}

/** getCloudMessage pages for GROUP_ID, newest first: 3 pages of 2 messages. */
export function cloudPages(): GetCloudMessageResponse[] {
  const page = (ids: string[], lastMsgId: string, hasMore: number, isOld = 0): GetCloudMessageResponse => ({
    error: 0,
    groupMsgs: ids.map((id, i) => groupMsg(id, { uidFrom: i % 2 ? FRIEND_A : STRANGER, dName: i % 2 ? "Nguyễn Văn Đạt" : "Lê Khách", content: `Tin lịch sử ${id}`, ts: String(T0 - (10 - Number(id.slice(-3))) * 60_000) })),
    lastMsgId, minMsgId: ids[ids.length - 1] ?? "0", maxMsgId: ids[0] ?? "0", msgJumpId: "0", hasMore, isOld,
    isFiltered: 0, isFilteredByPhase: 0, isFilteredByTimeJoin: 0, rootMsgId: null, isRootDel: 0, tsJoinGroup: null,
  });
  return [
    page(["7000000000006", "7000000000005"], "7000000000005", 1, 0),
    page(["7000000000004", "7000000000003"], "7000000000003", 1, 1),
    page(["7000000000002", "7000000000001"], "7000000000001", 0, 1),
  ];
}

export function phoneSync(): SyncMessagesResponse {
  return {
    conversations: [
      {
        threadId: FRIEND_B, type: 0, lastTs: T0 - 3_600_000, lastMsgId: "6000000000003", lastCliMsgId: "16000000000003",
        respondedByMe: true, partition: "oneone/NOISEDID1",
        messages: [
          { msgId: "6000000000001", cliMsgId: "16000000000001", uidFrom: FRIEND_B, ts: T0 - 7_200_000, msgType: 1, status: 4, content: "Bích đây, mai đi học nhóm không?" },
          { msgId: "0", cliMsgId: "16000000000002", uidFrom: OWN_ID, ts: T0 - 7_100_000, msgType: 1, status: 3, content: "Đi, 8h nhé" },
          {
            msgId: "6000000000003", cliMsgId: "16000000000003", uidFrom: FRIEND_B, ts: T0 - 3_600_000, msgType: 32, status: 4,
            content: JSON.stringify({ title: "", href: "https://f21-zpc.zdn.vn/jpg/5555.jpg" }),
            meta: { attachs: [{ href: "https://f21-zpc.zdn.vn/jpg/5555.jpg", thumb: "https://f21-zpc.zdn.vn/thumb/5555.jpg", params: JSON.stringify({ width: 800, height: 600 }) }], mentions: [] },
          },
        ],
      },
      { threadId: null, type: 0, lastTs: T0, lastMsgId: "0", lastCliMsgId: "0", respondedByMe: false, partition: "oneone/UNRESOLVED", messages: [] },
    ],
    errors: [],
  };
}
