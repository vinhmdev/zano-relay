import { TimeService } from "../../../../core/time/time_service.ts";
import { ValueTextService } from "../../../../core/text/value_text_service.ts";
import type {
  SyncedConversation,
  SyncedMessage,
  SyncProtoAttach,
  TAttachmentContent,
  TMention,
  TQuote,
  ZaloMessage,
} from "../../../../shared/zalo/zalo_client_model.ts";
import { THREAD_GROUP, THREAD_USER } from "../../../../shared/zalo/zalo_client_model.ts";
import type { Attachment } from "../../../media/attachments/index.ts";
import type { Mention, Message, MessageKind, MessageSource, Quote } from "../models/message_model.ts";

const toInt = TimeService.toInt;
const nonEmptyText = ValueTextService.nonEmptyText;

/**
 * Listener / cloud-history `msgType` strings → kind.
 * zca-js types `msgType` as plain `string`; the values below are what Zalo Web sends
 * (zca-js itself only names "webchat", "chat.todo" and "group.poll"). Unknown values
 * map to "other" and the raw string is always kept in messages.msg_type.
 */
const LISTENER_KINDS: Record<string, MessageKind> = {
  webchat: "text",
  "chat.photo": "photo",
  "chat.sticker": "sticker",
  "share.file": "file",
  "chat.video.msg": "video",
  "chat.voice": "voice",
  "chat.gif": "gif",
  "chat.recommended": "link",
  "chat.link": "link",
  "chat.location.new": "location",
  "chat.contact": "contact",
  "chat.todo": "todo",
  "group.poll": "poll",
};

/**
 * Phone-sync numeric `msgType` → kind. The numbers come from zca-js 2.4.0 models/Group.d.ts
 * (GroupTopic*MessageParams.msg_type: 1 text, 31 voice, 32 image, 44 video, 46 file, 49 gif).
 */
const SYNC_KINDS: Record<number, MessageKind> = { 1: "text", 31: "voice", 32: "photo", 44: "video", 46: "file", 49: "gif" };

function kindFromListenerType(msgType: string, content: unknown): MessageKind {
  const k = LISTENER_KINDS[msgType];
  if (k) return k;
  return typeof content === "string" ? "text" : "other";
}

const str = nonEmptyText;

function parseJsonObject(s: unknown): Record<string, unknown> | null {
  if (typeof s !== "string" || s === "") return null;
  try {
    const v: unknown = JSON.parse(s);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Normalise a Zalo id that may arrive as number or "0". */
function zid(v: unknown): string | null {
  const s = str(v);
  return s === null || s === "0" ? null : s;
}

interface AttachmentLike {
  href?: string | undefined;
  thumb?: string | undefined;
  title?: string | undefined;
  description?: string | undefined;
  params?: string | undefined;
  type?: string | undefined;
}

function attachmentFrom(kind: string, ordinal: number, c: AttachmentLike, raw: unknown): Attachment {
  const p = parseJsonObject(c.params) ?? {};
  const fileName = kind === "file" || kind === "video" ? str(c.title) ?? str(p.fileName) : str(p.fileName);
  const ext = str(p.fileExt) ?? str(p.extention) ?? (fileName && fileName.includes(".") ? fileName.split(".").pop() ?? null : null);
  return {
    ordinal,
    kind,
    url: str(c.href) ?? str(p.fileUrl) ?? str(p.rawUrl) ?? str(p.normalUrl),
    thumbUrl: str(c.thumb) ?? str(p.thumbUrl),
    hdUrl: str(p.hd) ?? str(p.hdUrl),
    fileName,
    fileExt: ext ? ext.toLowerCase() : null,
    fileSize: toInt(p.fileSize ?? p.totalSize ?? p.hdSize),
    width: toInt(p.width ?? p.video_width),
    height: toInt(p.height ?? p.video_height),
    durationMs: toInt(p.duration),
    checksum: str(p.checksum),
    raw,
  };
}

function quoteFrom(q: TQuote | undefined): Quote | null {
  if (!q) return null;
  return {
    msgId: zid(q.globalMsgId),
    cliMsgId: zid(q.cliMsgId),
    senderUid: zid(q.ownerId),
    text: str(q.msg),
  };
}

function mentionsFrom(list: TMention[] | undefined | null): Mention[] {
  return (list ?? []).map((m) => ({ uid: String(m.uid), pos: m.pos, len: m.len, type: m.type ?? null }));
}

/** Text that is worth indexing for search, derived from the content. */
function searchableText(kind: MessageKind, content: unknown): string | null {
  if (typeof content === "string") return content === "" ? null : content;
  if (!content || typeof content !== "object") return null;
  const c = content as Partial<TAttachmentContent> & Record<string, unknown>;
  const parts: string[] = [];
  switch (kind) {
    case "link":
      for (const v of [c.title, c.description, c.href]) if (typeof v === "string" && v) parts.push(v);
      break;
    case "file":
    case "photo":
    case "video":
    case "gif":
      if (typeof c.title === "string" && c.title) parts.push(c.title); // caption or file name
      if (typeof c.description === "string" && c.description) parts.push(c.description);
      break;
    case "location":
    case "todo":
    case "poll":
    case "contact":
      for (const v of [c.title, c.description]) if (typeof v === "string" && v) parts.push(v);
      break;
    default:
      if (typeof c.title === "string" && c.title) parts.push(c.title);
  }
  return parts.length ? parts.join("\n") : null;
}

function attachmentsFor(kind: MessageKind, content: unknown): Attachment[] {
  if (!content || typeof content !== "object") return [];
  if (kind === "sticker") {
    const s = content as Record<string, unknown>;
    return [{
      ordinal: 0, kind: "sticker", url: null, thumbUrl: null, hdUrl: null,
      fileName: `sticker:${str(s.catId) ?? "?"}/${str(s.id) ?? "?"}`, fileExt: null, fileSize: null,
      width: null, height: null, durationMs: null, checksum: null, raw: content,
    }];
  }
  if (["photo", "file", "video", "voice", "gif", "link"].includes(kind)) {
    return [attachmentFrom(kind, 0, content, content)];
  }
  return [];
}

/**
 * Map a listener / cloud-history message (UserMessage | GroupMessage).
 * `ownId`: the logged-in account. zca-js sets `isSelf` for listener payloads, but a message the
 * owner sent from another device and fetched via cloud history carries the real uid in `uidFrom`.
 */
function fromZaloMessage(msg: ZaloMessage, source: MessageSource, ownId?: string): Message {
  const d = msg.data;
  const kind = kindFromListenerType(d.msgType, d.content);
  const threadType: number = msg.type;
  const isGroup = threadType === THREAD_GROUP;
  const mentions = isGroup && "mentions" in d ? mentionsFrom(d.mentions) : [];
  const msgId = zid(d.msgId) ?? `cli:${d.uidFrom}:${d.cliMsgId}`;
  return {
    threadType: isGroup ? "group" : "user",
    zaloThreadId: msg.threadId,
    senderUid: zid(d.uidFrom),
    senderName: str(d.dName),
    msgId,
    cliMsgId: zid(d.cliMsgId),
    msgType: d.msgType,
    kind,
    contentText: searchableText(kind, d.content),
    contentJson: typeof d.content === "string" ? null : JSON.stringify(d.content),
    quote: quoteFrom(d.quote),
    sentAt: toInt(d.ts) ?? 0,
    isSelf: msg.isSelf || (ownId !== undefined && zid(d.uidFrom) === ownId),
    ttl: toInt(d.ttl),
    source,
    attachments: attachmentsFor(kind, d.content),
    mentions,
    raw: d,
  };
}

/** Map one message from `api.syncMessages()` (phone sync). Returns null when the thread id is unresolved. */
function fromSyncedMessage(conv: SyncedConversation, m: SyncedMessage, ownId: string): Message | null {
  if (!conv.threadId) return null;
  const known = SYNC_KINDS[m.msgType];
  const parsed = parseJsonObject(m.content);
  const kind: MessageKind = known ?? (parsed ? "other" : "text");
  const meta = m.meta;
  const attachs: SyncProtoAttach[] = meta?.attachs ?? [];
  const attachments = attachs.map((a, i) => attachmentFrom(kind === "text" ? "link" : kind, i, a, a));
  const contentText = kind === "text" ? (m.content || null) : parsed ? searchableText(kind, parsed) : (m.content || null);
  const q = meta?.quote;
  const msgId = m.msgId && m.msgId !== "0" ? m.msgId : `cli:${m.uidFrom ?? "?"}:${m.cliMsgId}`;
  return {
    threadType: Number(conv.type) === THREAD_USER ? "user" : "group",
    zaloThreadId: conv.threadId,
    senderUid: m.uidFrom,
    senderName: null,
    msgId,
    cliMsgId: zid(m.cliMsgId),
    msgType: `sync:${m.msgType}`,
    kind,
    contentText,
    contentJson: parsed ? JSON.stringify(parsed) : null,
    quote: q ? { msgId: zid(q.globalMsgId), cliMsgId: zid(q.cliMsgId), senderUid: zid(q.ownerId), text: str(q.msg) } : null,
    sentAt: m.ts,
    isSelf: m.uidFrom === ownId,
    ttl: meta?.ttl ?? null,
    source: "phone_sync",
    attachments,
    mentions: (meta?.mentions ?? []).map((x) => ({ uid: x.uid, pos: x.pos, len: x.len, type: x.type })),
    raw: { conversation: { threadId: conv.threadId, type: conv.type, partition: conv.partition }, message: m },
  };
}

/** Zalo message payloads (listener / cloud history / phone sync) → messages with attachments and mentions. */
export const MessageMapper = { fromZaloMessage, fromSyncedMessage, kindFromListenerType } as const;
