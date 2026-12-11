/**
 * The ONLY module that imports zca-js at runtime.
 *
 * Methods used (zca-js 2.4.0):
 *   new Zalo({ selfListen, checkUpdate, logging }), zalo.loginQR(opts, callback), zalo.login(credentials)
 *   api.getOwnId, api.getCookie, api.fetchAccountInfo, api.getAllFriends, api.getAllGroups,
 *   api.getGroupInfo, api.getGroupMembersInfo, api.getCloudMessage, api.syncMessages (its api.decryptGlobalID lookups paced),
 *   api.listener (start/stop/on/off/requestOldMessages)
 *   writes (MCP, messaging/outbound): api.sendMessage, api.addReaction, api.undo, api.sendSeenEvent
 */
import { LoginQRCallbackEventType, Zalo } from "zca-js";
import type { API, Credentials, Reactions } from "zca-js";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import type {
  AddReactionResponse,
  GetCloudMessageResponse,
  GroupInfoWithMembers,
  GroupMemberProfile,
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
} from "../../../../shared/zalo/zalo_client_model.ts";
import { TemporaryListenerAdapter } from "./temporary_listener_adapter.ts";

/** ws error events carry `message`; anything else is shown by type only (it may hold a URL with tokens). */
function describeEvent(e: unknown): string {
  const m = (e as { message?: unknown } | null)?.message;
  return typeof m === "string" ? m : typeof e;
}

function newZalo(onHttpStatus?: (status: number) => void): Zalo {
  // selfListen: also deliver messages sent by this account from other devices.
  // checkUpdate: off, no call to the npm registry. logging: off, so zca-js never prints
  // URLs or cookie-bearing data; we log ourselves through the redacting logger.
  // polyfill: plain fetch that also reports each response's status (zca-js drops it from its login errors).
  const polyfill = onHttpStatus
    ? (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const res = await fetch(input, init);
      onHttpStatus(res.status);
      return res;
    }) as typeof fetch
    : undefined;
  return new Zalo({ selfListen: true, checkUpdate: false, logging: false, ...(polyfill ? { polyfill } : {}) });
}

export class ZcaClientAdapter implements ZaloClient {
  readonly ownId: string;
  readonly listener: ZaloListener;
  private readonly api: API;
  private readonly base: SessionCredentials;

  constructor(api: API, base: SessionCredentials, log?: Logger) {
    this.api = api;
    this.base = base;
    this.ownId = api.getOwnId();
    this.listener = api.listener as unknown as ZaloListener;
    // zca-js re-emits every ws error as an EventEmitter "error"; with no handler attached that throws
    // and kills the process. Callers attach and detach their own handlers, and ws can emit "error"
    // after they are gone (ws.close() on a socket still CONNECTING), so one handler stays for good.
    this.listener.on("error", (err) => log?.debug(`Listener Zalo báo lỗi: ${err instanceof Error ? err.message : describeEvent(err)}`));
  }

  async fetchAccountInfo(): Promise<ZaloUser> {
    const res = await this.api.fetchAccountInfo();
    return res.profile;
  }

  async getAllFriends(): Promise<ZaloUser[]> {
    return this.api.getAllFriends();
  }

  async getAllGroupIds(): Promise<string[]> {
    const res = await this.api.getAllGroups();
    return Object.keys(res.gridVerMap ?? {});
  }

  async getGroupInfo(groupIds: string[]): Promise<Record<string, GroupInfoWithMembers>> {
    const res = await this.api.getGroupInfo(groupIds);
    return res.gridInfoMap ?? {};
  }

  async getGroupMembersInfo(memberIds: string[]): Promise<Record<string, GroupMemberProfile>> {
    const res = await this.api.getGroupMembersInfo(memberIds);
    return res.profiles ?? {};
  }

  async getCloudMessage(groupId: string, lastMsgId?: string, isOld?: number): Promise<GetCloudMessageResponse> {
    return this.api.getCloudMessage(groupId, lastMsgId, isOld === undefined ? undefined : { isOld });
  }

  async syncFromPhone(opts: PhoneSyncOptions): Promise<SyncMessagesResponse> {
    const request = () => this.withPacedIdLookups(opts.beforeIdLookup, () => this.api.syncMessages({
      from: opts.from,
      deviceName: opts.deviceName ?? "zano-relay",
      confirmTimeout: opts.confirmTimeoutMs ?? 120_000,
      ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
    }));
    // the daemon's listener is already connected and has its cipher key
    if (opts.listenerRunning) return request();
    // syncMessages needs a started listener that has received its cipher key (zca-js syncMessages.js)
    return TemporaryListenerAdapter.run(this.api.listener as unknown as ZaloListener, request, opts.signal ? { signal: opts.signal } : {});
  }

  /**
   * zca-js syncMessages looks up the real ids with `api.decryptGlobalID` (read off the API object at call time) in
   * a tight loop, one HTTP call per 50 ids. For the length of one sync, each lookup first awaits `before` (the
   * account's pacer), so a sync of all history does not fire hundreds of calls back to back (ADR-0009). Nothing else
   * in this process calls decryptGlobalID; the original is put back when the sync ends, however it ends.
   */
  private async withPacedIdLookups<T>(before: (() => Promise<void>) | undefined, run: () => Promise<T>): Promise<T> {
    if (!before) return run();
    const api = this.api as unknown as { decryptGlobalID: (...args: unknown[]) => Promise<unknown> };
    const original = api.decryptGlobalID;
    api.decryptGlobalID = async (...args: unknown[]) => {
      await before();
      return original.apply(this.api, args);
    };
    try {
      return await run();
    } finally {
      api.decryptGlobalID = original;
    }
  }

  async sendMessage(content: ZaloMessageContent, threadId: string, threadType: number): Promise<SendMessageResponse> {
    return this.api.sendMessage(content, threadId, threadType);
  }

  async addReaction(icon: string, target: ZaloMessageRef, threadId: string, threadType: number): Promise<AddReactionResponse> {
    // icon values come from the `Reactions` enum (validated by the caller); zca-js maps each to its rType
    return this.api.addReaction(icon as Reactions, { data: target, threadId, type: threadType });
  }

  async undo(target: ZaloMessageRef, threadId: string, threadType: number): Promise<UndoResponse> {
    return this.api.undo(target, threadId, threadType);
  }

  async sendSeenEvent(messages: SendSeenEventMessageParams[], threadType: number): Promise<SendSeenEventResponse> {
    return this.api.sendSeenEvent(messages, threadType);
  }

  /** Log in with saved credentials (zca-js `Zalo.login`). */
  /** `onHttpStatus` sees the status of every HTTP response during login (to classify a failure). */
  static async loginWithSession(creds: SessionCredentials, log?: Logger, onHttpStatus?: (status: number) => void): Promise<ZaloClient> {
    const api = await newZalo(onHttpStatus).login(creds as unknown as Credentials);
    return new ZcaClientAdapter(api, creds, log);
  }

  /** Interactive QR login (zca-js `Zalo.loginQR`). */
  static loginWithQr(hooks: QrLoginHooks, log: Logger): Promise<ZaloClient> {
    return loginWithQr(hooks, log);
  }

  currentCredentials(): SessionCredentials | null {
    try {
      const jar = this.api.getCookie();
      const cookies = jar.toJSON()?.cookies;
      if (!cookies || cookies.length === 0) return null;
      return { ...this.base, cookie: cookies };
    } catch {
      return null;
    }
  }
}


export interface QrLoginHooks {
  /** QR generated: PNG bytes. */
  onQr(png: Buffer): Promise<void> | void;
  onScanned(displayName: string): void;
  /** the QR expired: return false to stop (the login then fails), anything else makes a new QR */
  onExpired(): boolean | void;
  onCredentials(creds: SessionCredentials): void;
  /** the owner refused on the phone */
  onDeclined?(): void;
  /** stops the login at once (the config UI's Ctrl+C) */
  signal?: AbortSignal;
}

async function loginWithQr(hooks: QrLoginHooks, log: Logger): Promise<ZaloClient> {
  const got: { creds: SessionCredentials | null; abort: (() => unknown) | null } = { creds: null, abort: null };
  // zca-js hands out abort() with each event; the latest one stops the whole login
  const onAbort = () => got.abort?.();
  hooks.signal?.addEventListener("abort", onAbort, { once: true });
  let api: API;
  try {
    api = await qrLogin(hooks, log, (a) => { got.abort = a; }, (c) => { got.creds = c; });
  } finally {
    hooks.signal?.removeEventListener("abort", onAbort);
  }
  if (!got.creds) throw new Error("Đăng nhập QR không trả về thông tin phiên");
  return new ZcaClientAdapter(api, got.creds, log);
}

/** zca-js `loginQR`, forwarding each event to the hooks. */
function qrLogin(hooks: QrLoginHooks, log: Logger, setAbort: (abort: () => unknown) => void, setCaptured: (c: SessionCredentials) => void): Promise<API> {
  return newZalo().loginQR({}, async (event) => {
    if (event.actions) setAbort(event.actions.abort);
    if (hooks.signal?.aborted) {
      event.actions?.abort();
      return;
    }
    switch (event.type) {
      case LoginQRCallbackEventType.QRCodeGenerated:
        await hooks.onQr(Buffer.from(event.data.image, "base64"));
        break;
      case LoginQRCallbackEventType.QRCodeExpired:
        if (hooks.onExpired() === false) event.actions.abort();
        else event.actions.retry();
        break;
      case LoginQRCallbackEventType.QRCodeScanned:
        hooks.onScanned(event.data.display_name);
        break;
      case LoginQRCallbackEventType.QRCodeDeclined:
        log.warn("Đăng nhập bị từ chối trên điện thoại");
        hooks.onDeclined?.();
        break;
      case LoginQRCallbackEventType.GotLoginInfo: {
        const creds = { imei: event.data.imei, userAgent: event.data.userAgent, cookie: event.data.cookie };
        setCaptured(creds);
        hooks.onCredentials(creds);
        break;
      }
    }
  });
}
