/**
 * The boundary between this app and zca-js.
 *
 * Only domains/identity/session/adapters/zca_client_adapter.ts imports "zca-js" at runtime.
 * Everything else (mappers, use cases, tests) talks to the `ZaloClient` interface below, and
 * uses the payload types re-exported here (type-only imports are erased at runtime); test fixtures may
 * also import zca-js types directly. Tests implement ZaloClient with a fake, so no test ever touches the network.
 *
 * Verified against zca-js 2.4.0 (dist/*.d.ts).
 */
import type {
  CloseReason,
  FriendEvent,
  GetCloudMessageResponse,
  GroupEvent,
  GroupInfo,
  GroupMemberProfile,
  Message,
  Reaction,
  SyncedConversation,
  SyncedMessage,
  SyncMessagesResponse,
  SyncProgress,
  Undo,
  User,
  TQuote,
  TMention,
  TAttachmentContent,
  SyncProtoAttach,
  MessageContent,
  SendMessageQuote,
  SendMessageResponse,
  SendSeenEventMessageParams,
  AddReactionResponse,
  UndoResponse,
  SendSeenEventResponse,
} from "zca-js";

export type {
  FriendEvent,
  GetCloudMessageResponse,
  GroupEvent,
  GroupInfo,
  GroupMemberProfile,
  Message as ZaloMessage,
  Reaction as ZaloReaction,
  SyncedConversation,
  SyncedMessage,
  SyncMessagesResponse,
  SyncProgress,
  Undo as ZaloUndo,
  User as ZaloUser,
  TQuote,
  TMention,
  TAttachmentContent,
  SyncProtoAttach,
  MessageContent as ZaloMessageContent,
  SendMessageQuote,
  SendMessageResponse,
  SendSeenEventMessageParams,
  AddReactionResponse,
  UndoResponse,
  SendSeenEventResponse,
};

/** A message as zca-js needs it to react to or undo it: both the global and the client id. */
export interface ZaloMessageRef {
  msgId: string;
  cliMsgId: string;
}

/** Mirrors zca-js `ThreadType` (User = 0, Group = 1) without importing the runtime enum. */
export const THREAD_USER = 0;
export const THREAD_GROUP = 1;

/** Mirrors zca-js `CloseReason` values used for reconnect decisions. */
export const CLOSE_DUPLICATE = 3000 satisfies CloseReason;
export const CLOSE_KICKED = 3003 satisfies CloseReason;

export type GroupInfoWithMembers = GroupInfo & { memVerList?: string[] };

/** Saved login material. Same shape zca-js `Zalo.login()` accepts. */
export interface SessionCredentials {
  imei: string;
  userAgent: string;
  cookie: unknown[];
  language?: string;
}

export interface ListenerEvents {
  connected: [];
  disconnected: [code: number, reason: string];
  closed: [code: number, reason: string];
  error: [error: unknown];
  message: [message: Message];
  old_messages: [messages: Message[], type: number];
  reaction: [reaction: Reaction];
  old_reactions: [reactions: Reaction[], isGroup: boolean];
  undo: [undo: Undo];
  group_event: [event: GroupEvent];
  friend_event: [event: FriendEvent];
  cipher_key: [key: string];
}

export type ListenerEventName = keyof ListenerEvents;

/** The subset of zca-js `Listener` we use. */
export interface ZaloListener {
  on<K extends ListenerEventName>(event: K, fn: (...args: ListenerEvents[K]) => void): unknown;
  off<K extends ListenerEventName>(event: K, fn: (...args: ListenerEvents[K]) => void): unknown;
  start(opts?: { retryOnClose?: boolean }): void;
  stop(): void;
  /** Ask the server for messages newer than lastMsgId; answered via `old_messages`. */
  requestOldMessages(threadType: number, lastMsgId?: string | null): void;
}

export interface PhoneSyncOptions {
  from: number;
  /** the listener is already started by this process (the daemon): use it, do not start or stop it */
  listenerRunning?: boolean;
  deviceName?: string;
  confirmTimeoutMs?: number;
  /** abort the phone sync (stops a listener started for it), e.g. when the listener lease is lost */
  signal?: AbortSignal;
  onProgress?: (p: SyncProgress) => void;
  /**
   * Awaited before each id lookup the sync makes once the phone has sent everything (api.decryptGlobalID, one
   * HTTP call per ≤50 noised ids): a long range means many lookups, and they go through the account's pacer (ADR-0009).
   */
  beforeIdLookup?: () => Promise<void>;
}

export interface ZaloClient {
  readonly ownId: string;
  readonly listener: ZaloListener;
  fetchAccountInfo(): Promise<User>;
  getAllFriends(): Promise<User[]>;
  getAllGroupIds(): Promise<string[]>;
  getGroupInfo(groupIds: string[]): Promise<Record<string, GroupInfoWithMembers>>;
  getGroupMembersInfo(memberIds: string[]): Promise<Record<string, GroupMemberProfile>>;
  /** One page (≤50) of group history from the cloud message service. */
  getCloudMessage(groupId: string, lastMsgId?: string, isOld?: number): Promise<GetCloudMessageResponse>;
  /** "Đồng bộ tin nhắn" from the phone: needs the phone online and a confirmation tap. */
  syncFromPhone(opts: PhoneSyncOptions): Promise<SyncMessagesResponse>;
  /** Current cookies (they may have been refreshed by the server), for re-saving the session. */
  currentCredentials(): SessionCredentials | null;

  // ---------- writes (messaging/outbound; every call is audited, allow-listed and paced) ----------
  /**
   * api.sendMessage: text with mentions / quote, and/or attachments. Images may be passed as
   * `{ data, filename, metadata: { totalSize, width, height } }` (no image metadata getter needed).
   * Non-image files and videos finish uploading over the websocket ('file_done'), so they only
   * complete while this process's listener is started.
   */
  sendMessage(content: MessageContent, threadId: string, threadType: number): Promise<SendMessageResponse>;
  /** api.addReaction; `icon` is a zca-js `Reactions` value ("/-heart", "/-strong", …; "" clears). */
  addReaction(icon: string, target: ZaloMessageRef, threadId: string, threadType: number): Promise<AddReactionResponse>;
  /** api.undo: recall ("thu hồi") one of this account's own messages for everyone. */
  undo(target: ZaloMessageRef, threadId: string, threadType: number): Promise<UndoResponse>;
  /** api.sendSeenEvent: mark messages as read (needs the full original message fields). */
  sendSeenEvent(messages: SendSeenEventMessageParams[], threadType: number): Promise<SendSeenEventResponse>;
}

/** zca-js `ZaloApiError` carries an optional numeric `code`. */
export function zaloErrorCode(err: unknown): number | null {
  if (err && typeof err === "object" && "code" in err) {
    const c = err.code;
    return typeof c === "number" ? c : null;
  }
  return null;
}
