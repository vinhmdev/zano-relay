import { EventEmitter } from "node:events";
import type {
  AddReactionResponse,
  GetCloudMessageResponse,
  GroupInfoWithMembers,
  GroupMemberProfile,
  ListenerEventName,
  ListenerEvents,
  PhoneSyncOptions,
  SessionCredentials,
  SendMessageResponse,
  SendSeenEventMessageParams,
  SendSeenEventResponse,
  SyncMessagesResponse,
  UndoResponse,
  ZaloClient,
  ZaloMessageContent,
  ZaloMessageRef,
  ZaloUser,
  ZaloListener,
} from "../../src/shared/zalo/zalo_client_model.ts";
import { cloudPages, FRIENDS, GROUPS, MEMBER_PROFILES, OWN_ID, phoneSync, SELF_PROFILE } from "../fixtures/zalo_payload_fixture.ts";

/** In-memory stand-in for the zca-js listener. Tests drive it with emit(). */
export class FakeListener extends EventEmitter implements ZaloListener {
  started = 0;
  stopped = 0;
  oldMessageRequests: Array<{ threadType: number; lastMsgId: string | null | undefined }> = [];
  running = false;
  /** when true, start() fails to connect: zca-js emits 'closed' instead of 'connected' */
  failConnect = false;
  /** when false, the socket connects but the cipher key never arrives */
  sendCipherKey = true;
  /**
   * when set, every start() connects and Zalo closes the socket again at once with this code, and zca-js
   * gives up ('closed'): the pattern after another Zalo Web took the listener (code 1006 within ms)
   */
  dropRightAfterConnect: number | null = null;

  override on<K extends ListenerEventName>(event: K, fn: (...args: ListenerEvents[K]) => void): this {
    return super.on(event, fn as (...args: unknown[]) => void);
  }
  override off<K extends ListenerEventName>(event: K, fn: (...args: ListenerEvents[K]) => void): this {
    return super.off(event, fn as (...args: unknown[]) => void);
  }
  fire<K extends ListenerEventName>(event: K, ...args: ListenerEvents[K]): void {
    this.emit(event, ...args);
  }
  start(): void {
    if (this.running) throw new Error("Already started");
    this.running = true;
    this.started++;
    if (this.failConnect) {
      queueMicrotask(() => {
        this.running = false;
        this.fire("closed", 1006, "");
      });
      return;
    }
    // like zca-js: 'connected' when the socket opens, then the cipher key in the first frame
    queueMicrotask(() => {
      this.fire("connected");
      if (this.dropRightAfterConnect !== null && this.running) {
        this.drop(this.dropRightAfterConnect);
        return;
      }
      if (this.running && this.sendCipherKey) this.fire("cipher_key", "fake-cipher-key");
    });
  }
  stop(): void {
    this.stopped++;
    if (!this.running) return;
    this.running = false;
    queueMicrotask(() => this.fire("closed", 1000, ""));
  }
  /** Simulate the server dropping the socket and zca-js giving up. */
  drop(code: number, reason = ""): void {
    this.running = false;
    this.fire("disconnected", code, reason);
    this.fire("closed", code, reason);
  }
  /** Simulate the server closing the socket with a code zca-js retries itself (3003 in the 2026-12-10 log): it reconnects. */
  dropAndRetry(code: number, reason = ""): void {
    this.running = false;
    this.fire("disconnected", code, reason);
    this.start();
  }
  requestOldMessages(threadType: number, lastMsgId?: string | null): void {
    this.oldMessageRequests.push({ threadType, lastMsgId });
  }
}

export interface FakeCall { method: string; args: unknown[] }

/** ZaloClient backed by fixtures. Never touches the network. */
export class FakeZaloClient implements ZaloClient {
  readonly ownId = OWN_ID;
  readonly listener = new FakeListener();
  calls: FakeCall[] = [];
  friends: ZaloUser[] = FRIENDS;
  groups: Record<string, GroupInfoWithMembers> = GROUPS;
  pages: Record<string, GetCloudMessageResponse[]> = {};
  /** throw these errors (in order) before succeeding, keyed by method */
  failures: Record<string, unknown[]> = {};
  phone: SyncMessagesResponse = phoneSync();

  constructor() {
    const ids = Object.keys(GROUPS);
    this.pages[ids[0] ?? ""] = cloudPages();
  }

  private record(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args });
    const queue = this.failures[method];
    if (queue && queue.length) throw queue.shift();
  }

  count(method: string): number {
    return this.calls.filter((c) => c.method === method).length;
  }

  async fetchAccountInfo(): Promise<ZaloUser> {
    this.record("fetchAccountInfo");
    return SELF_PROFILE;
  }
  /** when set, getAllFriends waits for it: holds a sync in flight */
  friendsGate: Promise<void> | null = null;
  async getAllFriends(): Promise<ZaloUser[]> {
    this.record("getAllFriends");
    if (this.friendsGate) await this.friendsGate;
    return this.friends;
  }
  async getAllGroupIds(): Promise<string[]> {
    this.record("getAllGroups");
    return Object.keys(this.groups);
  }
  async getGroupInfo(ids: string[]): Promise<Record<string, GroupInfoWithMembers>> {
    this.record("getGroupInfo", ids);
    return Object.fromEntries(ids.filter((id) => this.groups[id]).map((id) => [id, this.groups[id] as GroupInfoWithMembers]));
  }
  async getGroupMembersInfo(ids: string[]): Promise<Record<string, GroupMemberProfile>> {
    this.record("getGroupMembersInfo", ids);
    return Object.fromEntries(ids.filter((id) => MEMBER_PROFILES[id]).map((id) => [id, MEMBER_PROFILES[id] as GroupMemberProfile]));
  }
  /** Pages are served by cursor: no cursor → first page; cursor X → the page after the one whose lastMsgId is X. */
  async getCloudMessage(groupId: string, lastMsgId?: string, isOld?: number): Promise<GetCloudMessageResponse> {
    this.record("getCloudMessage", groupId, lastMsgId, isOld);
    const pages = this.pages[groupId] ?? [];
    const empty: GetCloudMessageResponse = { error: 0, groupMsgs: [], lastMsgId: lastMsgId ?? "0", minMsgId: "0", maxMsgId: "0", msgJumpId: "0", hasMore: 0, isOld: 0, isFiltered: 1, isFilteredByPhase: 0, isFilteredByTimeJoin: 0, rootMsgId: null, isRootDel: 0, tsJoinGroup: null };
    if (!lastMsgId) return pages[0] ?? empty;
    const idx = pages.findIndex((p) => p.lastMsgId === lastMsgId);
    return pages[idx + 1] ?? empty;
  }
  /** id lookups (api.decryptGlobalID) a phone sync makes after the phone has sent everything */
  phoneIdLookups = 2;
  /** when set, syncFromPhone waits for it (or for opts.signal to abort) before answering */
  phoneGate: Promise<void> | null = null;
  async syncFromPhone(opts: PhoneSyncOptions): Promise<SyncMessagesResponse> {
    this.record("syncMessages", opts.from);
    const gate = this.phoneGate;
    if (gate) {
      await new Promise<void>((resolve, reject) => {
        void gate.then(resolve);
        opts.signal?.addEventListener("abort", () => reject(opts.signal?.reason instanceof Error ? opts.signal.reason : new Error("aborted")), { once: true });
      });
    }
    // the order zca-js syncMessages reports in: phone status, conversation count, messages per batch, then the id lookups
    opts.onProgress?.({ type: "device_status", status: 3 });
    opts.onProgress?.({ type: "device_status", status: 4 });
    const total = this.phone.conversations.length;
    opts.onProgress?.({ type: "conversations", total });
    const messages = this.phone.conversations.reduce((n, c) => n + c.messages.length, 0);
    opts.onProgress?.({ type: "messages", conversations: total, totalConversations: total, messages });
    for (let i = 0; i < this.phoneIdLookups; i++) {
      await opts.beforeIdLookup?.();
      this.record("decryptGlobalID", i);
    }
    return this.phone;
  }
  /** Nothing to persist: a fake client must never leave dummy credentials in a session file (QA round 2, N4). */
  currentCredentials(): SessionCredentials | null {
    return null;
  }

  /** Next msgId handed out by sendMessage (text first, then one per attachment). */
  nextMsgId = 9_000_000_000_001;
  /** When set, sendMessage waits for it (an upload whose confirmation never comes). */
  sendGate: Promise<void> | null = null;
  async sendMessage(content: ZaloMessageContent, threadId: string, threadType: number): Promise<SendMessageResponse> {
    this.record("sendMessage", content, threadId, threadType);
    if (this.sendGate) await this.sendGate;
    const attachments = content.attachments === undefined ? [] : Array.isArray(content.attachments) ? content.attachments : [content.attachments];
    const text = content.msg.length > 0 ? { msgId: this.nextMsgId++ } : null;
    return { message: text, attachment: attachments.map(() => ({ msgId: this.nextMsgId++ })) };
  }
  async addReaction(icon: string, target: ZaloMessageRef, threadId: string, threadType: number): Promise<AddReactionResponse> {
    this.record("addReaction", icon, target, threadId, threadType);
    return { msgIds: [Number(target.msgId)] };
  }
  async undo(target: ZaloMessageRef, threadId: string, threadType: number): Promise<UndoResponse> {
    this.record("undo", target, threadId, threadType);
    return { status: 0 };
  }
  async sendSeenEvent(messages: SendSeenEventMessageParams[], threadType: number): Promise<SendSeenEventResponse> {
    this.record("sendSeenEvent", messages, threadType);
    return { status: 0 };
  }
}

/** Sleep that records requested delays and resolves immediately. */
export function fakeSleep(): { sleep: (ms: number) => Promise<void>; delays: number[] } {
  const delays: number[] = [];
  return { delays, sleep: async (ms) => { delays.push(ms); } };
}
