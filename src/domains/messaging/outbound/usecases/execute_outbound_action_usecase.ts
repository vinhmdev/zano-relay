import { createHash } from "node:crypto";
import path from "node:path";
import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import { ImageProbeService } from "../../../../core/media/image_probe_service.ts";
import type { ResolvedConfig } from "../../../../shared/config/app_config.ts";
import type { AgentDraftReceipt, AgentDraftRequest, Pacer } from "../../../../shared/mcp/mcp_tool_context_model.ts";
import {
  THREAD_GROUP,
  THREAD_USER,
  type SendSeenEventMessageParams,
  type ZaloClient,
  type ZaloMessageContent,
} from "../../../../shared/zalo/zalo_client_model.ts";
import { ListAccountsUseCase } from "../../../identity/account/index.ts";
import { IngestPayloadUseCase } from "../../../sync/ingest/index.ts";
import type { Conversation } from "../../conversations/index.ts";
import { ConversationRepository } from "../../conversations/index.ts";
import { MessageRepository, type Message, type StoredMessage } from "../../messages/index.ts";
import { GetSendPolicyUseCase, SendPolicyRuleService, type AgentWriteContext, type AgentWriteDecision, type SendPolicy } from "../../send_policies/index.ts";
import { CloudThreadRepository } from "../adapters/cloud_thread_repository.ts";
import { SendAttemptRepository } from "../adapters/send_attempt_repository.ts";
import { SendSettingsRepository } from "../adapters/send_settings_repository.ts";
import { UploadFileAdapter } from "../adapters/upload_file_adapter.ts";
import { OutboundRefusedError, type OutboundAction, type SendAttemptInput, type SendOrigin } from "../models/send_attempt_model.ts";
import type { ReactionName } from "../models/reaction_name_model.ts";
import { RawMessageService } from "../services/raw_message_service.ts";
import { SendPolicyService } from "../services/send_policy_service.ts";
import { CheckTextMessageUseCase } from "./check_text_message_usecase.ts";
import { ImportAllowlistUseCase } from "./import_allowlist_usecase.ts";

/** How long send_file waits for Zalo to confirm the upload over the websocket. */
const UPLOAD_CONFIRM_TIMEOUT_MS = 120_000;

/** What the outbound pipeline needs from its host process. */
export interface OutboundDeps {
  db: Db;
  /**
   * the values read at start; `send.enabled` is NOT taken from here but re-read from `configFile` on every write, and
   * `send.allowlist` only feeds the one-time import into per-conversation modes (ImportAllowlistUseCase)
   */
  send: ResolvedConfig["send"];
  /** the config.yaml this process runs with: its `send.enabled` is the send switch (ADR-0010) */
  configFile: string;
  /** the commands the refusal names to turn sending on, for this instance (the config page, `config send on`) */
  turnOnHint: { page: string; cli: string };
  /** largest file send_image / send_file will read */
  maxFileBytes: number;
  log: Logger;
  now(): number;
  zalo(): Promise<ZaloClient>;
  pacer(ownUid: string): Pacer;
  /** true only where this process owns the listener and it is connected with its cipher key (file uploads finish over it) */
  listenerReady(): boolean;
  /** send_file: give up waiting for Zalo's upload confirmation after this long (default UPLOAD_CONFIRM_TIMEOUT_MS) */
  uploadTimeoutMs?: number;
  /**
   * Whether this conversation is the account's linked "Cloud của tôi" thread, the only target of Zano-relay's own notices
   * (origin `system`), and the one thread no other origin may write to. Left out, the link in `cloud_threads` decides
   * (messaging/drafts records it when the owner types the link code there); with no link, every system send is refused.
   */
  isLinkedCloudThread?(conversation: Conversation): boolean;
  /**
   * Save an agent's send_message as a draft for the owner (Chỉ nháp, or a needs_answer group without a tag of the owner).
   * messaging/drafts stores it; bootstrap composes this, since drafts imports outbound. Throws OutboundRefusedError when
   * the draft is refused. Left out, such a send is refused.
   */
  saveAsDraft?(input: AgentDraftRequest): AgentDraftReceipt;
  /** the MCP client's name, recorded on a draft a send became */
  clientLabel?: string | null;
}

export type OutboundRequest =
  | {
    action: "send_message"; conversation: Conversation; text: string; mentions: string[]; quote: StoredMessage | null; dryRun: boolean;
    /** the incoming message an agent answers (`in_response_to`); required in groups for origin mcp (ADR-0007 §6 step 5) */
    inResponseTo?: StoredMessage | null;
  }
  | { action: "send_image"; conversation: Conversation; path: string; caption: string; dryRun: boolean }
  | { action: "send_file"; conversation: Conversation; path: string; dryRun: boolean }
  | { action: "react_to_message"; message: StoredMessage; reaction: ReactionName; dryRun: boolean }
  | { action: "undo_message"; message: StoredMessage; dryRun: boolean }
  | { action: "mark_conversation_read"; conversation: Conversation; dryRun: boolean };

/**
 * Who asks, and for what (ADR-0007 §6). Default: an agent over MCP. `owner_ui` (a draft the owner sends on the config
 * page) and `owner_zalo` (the owner answering ok in "Cloud của tôi") pass the agents' gates (the send switch, Chỉ nháp, the
 * group trigger, "Ẩn khỏi agent": the owner's approval), never Chặn. `system` (Zano-relay's own notices) is refused
 * everywhere but the linked "Cloud của tôi" thread (`OutboundDeps.isLinkedCloudThread`), where it skips the send switch,
 * the send mode and "Ẩn khỏi agent"; no other origin may write there (§6 step 3). Dry run, account check and pacing apply
 * to every origin, the rate limits to every origin but `system` (the Cloud review caps its own posts, ADR-0007 §7.2).
 */
export interface OutboundOrigin {
  origin: SendOrigin;
  draftId?: number | null;
}

export interface OutboundResult {
  /** drafted: an agent's send_message saved as a draft for the owner instead of sent (no send_attempts row; the draft is the record) */
  status: "sent" | "dry_run" | "refused" | "failed" | "drafted";
  /** send_attempts.id; null only when drafted */
  attemptId: number | null;
  action: OutboundAction;
  reason?: string;
  /** what would be / was sent, for the agent to check */
  preview: Record<string, unknown>;
  /** messages.id of the stored sent message (send_*), or of the target (react_to_message / undo_message / mark_conversation_read) */
  messageId?: number | null;
  resultMsgId?: string | null;
  /** drafted: the draft and when it expires unless the owner acts */
  draft?: AgentDraftReceipt;
}

const IMAGE_EXT = { jpeg: "jpg", png: "png", webp: "webp", gif: "gif" } as const;

/** Rejects after `ms` with a reason that says the outcome is unknown. */
function withTimeout<T>(work: Promise<T>, ms: number, reason: string): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(reason)), ms); });
  return Promise.race([work, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

/**
 * The single path every write goes through, for every origin (OutboundOrigin): target → send mode of the conversation
 * (ADR-0007 §6: Chặn refuses agents and the owner; for agents also "Ẩn khỏi agent" and the group trigger, and a text
 * send_message into Chỉ nháp, or into a needs_answer group without a tag of the owner, is saved as a draft for the owner
 * instead, whatever the send switch says; Zano-relay's own notices, origin `system`, skip the mode) → send switch
 * (config.yaml, re-read; agents only; origin system only into the linked Cloud thread) → action checks → dry run or
 * rate limit (audited as pending in the same transaction) → login and account check → shared
 * pacing → send switch again → zca-js call → audit result, and sent messages stored with source 'sent' so the
 * listener's echo of the same msgId merges into that row.
 */
export class ExecuteOutboundActionUseCase {
  private readonly deps: OutboundDeps;
  private readonly attempts: SendAttemptRepository;
  private readonly conversations: ConversationRepository;
  private readonly messages: MessageRepository;
  private readonly textCheck: CheckTextMessageUseCase;

  constructor(deps: OutboundDeps) {
    this.deps = deps;
    this.attempts = new SendAttemptRepository(deps.db, () => deps.now());
    this.conversations = new ConversationRepository(deps.db, () => deps.now());
    this.messages = new MessageRepository(deps.db, () => deps.now());
    this.textCheck = new CheckTextMessageUseCase(deps.db, () => deps.now());
  }

  /**
   * Why a write is refused right now because of the send switch, or null when sending is on. Read from config.yaml at
   * every call, so the owner's switch on the config page or `config send on|off` applies without a restart (ADR-0010);
   * a file that cannot be read refuses too (fail closed).
   */
  sendSwitchRefusal(): string | null {
    let isEnabled: boolean;
    try {
      isEnabled = new SendSettingsRepository(this.deps.configFile).read().isEnabled;
    } catch (err) {
      return `không đọc được file cấu hình nên không gửi: ${(err as Error).message}`;
    }
    if (isEnabled) return null;
    const { page, cli } = this.deps.turnOnHint;
    // addressed to the agent: the commands are for the owner to read, an agent with a shell must not run them (ADR-0010 §6)
    return "Gửi tin qua Zalo đang tắt (send.enabled: false). Đây là công tắc của chủ tài khoản: agent không được tự bật, "
      + "không chạy lệnh bật, không sửa config.yaml, không gọi API của trang cấu hình. Hãy dừng việc gửi và báo chủ tài khoản. "
      + `Chủ tài khoản bật ở công tắc "Cho phép gửi tin qua Zalo", mục Tổng quan của trang cấu hình (${page}), hoặc bằng lệnh ${cli}. `
      + "(Sending to Zalo is turned off by the owner. Do not turn it on yourself, by command, config edit or API; ask the owner.)";
  }

  /** Refuse and audit a write before its target is even looked up when sending is off; null when it may go on. */
  refuseWhenSendOff(action: OutboundAction, request: Record<string, unknown>): OutboundResult | null {
    const reason = this.sendSwitchRefusal();
    if (reason === null) return null;
    const id = this.attempts.record({ accountId: null, action, conversationId: null, threadType: null, zaloThreadId: null, targetLabel: null, messageId: null, request }, "refused", reason);
    return { status: "refused", attemptId: id, action, reason, preview: {} };
  }

  /** Audit an attempt whose target could not be resolved (not found / ambiguous). */
  recordUnresolved(action: OutboundAction, request: Record<string, unknown>, reason: string): number {
    return this.attempts.record({ accountId: null, action, conversationId: null, threadType: null, zaloThreadId: null, targetLabel: null, messageId: null, request }, "refused", reason);
  }

  async execute(req: OutboundRequest, by: OutboundOrigin = { origin: "mcp" }): Promise<OutboundResult> {
    const conv = "conversation" in req ? req.conversation : this.conversations.getConversation(req.message.conversationId);
    const targetMessage = "message" in req ? req.message : null;
    const audit: SendAttemptInput = {
      accountId: conv?.accountId ?? targetMessage?.accountId ?? null, action: req.action,
      conversationId: conv?.id ?? null, threadType: conv?.threadType ?? null, zaloThreadId: conv?.zaloThreadId ?? null,
      targetLabel: conv?.name ?? null, messageId: targetMessage?.id ?? null, request: this.redact(req),
      origin: by.origin, draftId: by.draftId ?? null,
    };
    // the owner's own approval (a draft sent on the page) is not an agent's write: the agents' gates do not apply to it
    const isOwnerApproved = by.origin === "owner_ui" || by.origin === "owner_zalo";
    const cloud = conv == null ? { isLinked: false, isConfirmed: false } : this.cloudLinkOf(conv);
    // Zano-relay's own notices go only into the linked "Cloud của tôi" thread, once the owner confirmed it, and reach it
    // while agent sending is off
    const isSystemToCloud = by.origin === "system" && cloud.isConfirmed;
    const skipsSwitch = isOwnerApproved || isSystemToCloud;
    let prepared: Prepared;
    let isDraft: boolean;
    try {
      if (by.origin === "system" && !isSystemToCloud) {
        throw new OutboundRefusedError("Zano-relay chỉ tự gửi thông báo vào hội thoại \"Cloud của tôi\" đã liên kết");
      }
      if (!conv) throw new OutboundRefusedError("không tìm thấy hội thoại của tin nhắn");
      const cloudRefusal = this.cloudRefusal(conv, by.origin, cloud.isLinked);
      if (cloudRefusal !== null) throw new OutboundRefusedError(cloudRefusal);
      const decision = this.policyDecision(req, conv, by.origin);
      if (decision.kind === "refuse") throw new OutboundRefusedError(decision.reason);
      // a draft sends nothing: the owner approves it, so the send switch does not apply (ADR-0007 "Send modes, as built")
      isDraft = decision.kind === "draft";
      // the send switch is the owner's gate on agents (ADR-0010); an owner-approved write passes it (ADR-0007 "Drafts, as built")
      const switchRefusal = skipsSwitch || isDraft ? null : this.sendSwitchRefusal();
      if (switchRefusal !== null) throw new OutboundRefusedError(switchRefusal);
      prepared = this.prepare(req, conv);
      if (isDraft && req.action === "send_message" && !req.dryRun) return this.saveAsDraft(req, conv, prepared);
    } catch (err) {
      if (!(err instanceof OutboundRefusedError)) throw err;
      const id = this.attempts.record(audit, "refused", err.message);
      return { status: "refused", attemptId: id, action: req.action, reason: err.message, preview: {} };
    }

    if (isDraft) {
      // dry_run: true on a send that would become a draft: say so and save nothing
      const reason = "dry_run: true; tin này sẽ thành nháp chờ chủ tài khoản duyệt, không gửi thẳng";
      const id = this.attempts.record(audit, "dry_run", reason);
      return { status: "dry_run", attemptId: id, action: req.action, reason, preview: prepared.preview };
    }

    if (req.dryRun || this.deps.send.dryRun) {
      const reason = this.deps.send.dryRun ? "send.dry_run: true trong config (chưa gửi thật)" : "dry_run: true";
      const id = this.attempts.record(audit, "dry_run", reason);
      return { status: "dry_run", attemptId: id, action: req.action, reason, preview: prepared.preview, messageId: targetMessage?.id ?? null };
    }

    const slot = this.attempts.reserve(audit, { perMinute: this.deps.send.perMinute, perHour: this.deps.send.perHour });
    if (!slot.ok) return { status: "refused", attemptId: slot.attemptId, action: req.action, reason: slot.reason, preview: prepared.preview };

    try {
      const client = await this.deps.zalo();
      const owner = ListAccountsUseCase.execute(this.deps.db).find((a) => a.id === conv.accountId);
      if (!owner || owner.zaloUid !== client.ownId) {
        throw new OutboundRefusedError("hội thoại thuộc tài khoản Zalo khác với tài khoản đang đăng nhập");
      }
      await this.deps.pacer(client.ownId).wait();
      // the owner may have turned sending off while this write waited for login or its turn in the pacer
      const lateRefusal = skipsSwitch ? null : this.sendSwitchRefusal();
      if (lateRefusal !== null) throw new OutboundRefusedError(lateRefusal);
      // and the owner may have undone (Bỏ nối) or replaced the Cloud link meanwhile: a notice never reaches a thread no longer linked
      if (by.origin === "system" && !this.cloudLinkOf(conv).isConfirmed) {
        throw new OutboundRefusedError("\"Cloud của tôi\" đã bỏ nối hoặc đổi trong lúc tin chờ lượt gửi; không gửi");
      }
      const out = await prepared.run(client);
      this.attempts.finish(slot.attemptId, "sent", { resultMsgId: out.resultMsgId, messageId: out.messageId });
      return { status: "sent", attemptId: slot.attemptId, action: req.action, preview: prepared.preview, messageId: out.messageId, resultMsgId: out.resultMsgId };
    } catch (err) {
      const reason = (err as Error).message;
      if (err instanceof OutboundRefusedError) {
        // refused before anything reached Zalo: a refused row does not count against the limits
        this.attempts.finish(slot.attemptId, "refused", { reason });
        return { status: "refused", attemptId: slot.attemptId, action: req.action, reason, preview: prepared.preview };
      }
      this.attempts.finish(slot.attemptId, "failed", { reason });
      this.deps.log.warn(`${req.action} thất bại (attempt ${slot.attemptId}): ${reason}`);
      return { status: "failed", attemptId: slot.attemptId, action: req.action, reason, preview: prepared.preview };
    }
  }

  /**
   * What the conversation's send mode does with this write now (ADR-0007 §6 steps 4 and 5): send, draft or refuse. Read
   * from the database on every call. The one-time import of `send.allowlist` runs first when this account has not had it
   * yet. Zano-relay's own notices (origin `system`, posted into "Cloud của tôi") skip the mode and the hidden flag
   * entirely, so a Cloud thread set to Chặn or hidden still gets them; owner origins (`owner_ui`, `owner_zalo`) skip the
   * agents' rules but not Chặn. Only an agent's write (origin mcp) can become a draft.
   */
  private policyDecision(req: OutboundRequest, conv: Conversation, origin: OutboundOrigin["origin"]): AgentWriteDecision {
    if (origin === "system") return { kind: "send" };
    const isOwnerApproved = origin === "owner_ui" || origin === "owner_zalo";
    new ImportAllowlistUseCase(this.deps.db, this.deps.log, this.deps.send.allowlist, () => this.deps.now()).execute(conv.accountId);
    const policy: SendPolicy = new GetSendPolicyUseCase(this.deps.db).execute({ accountId: conv.accountId, threadType: conv.threadType, zaloThreadId: conv.zaloThreadId });
    if (isOwnerApproved) {
      return policy.mode === "blocked"
        // this reason reaches the page and Cloud: a chat with no stored name is never named by its Zalo id there
        ? { kind: "refuse", reason: `${conv.name === conv.zaloThreadId ? "hội thoại này" : `hội thoại "${conv.name}"`} đang ở chế độ Chặn: đổi chế độ ở mục Quyền gửi trước khi gửi` }
        : { kind: "send" };
    }
    // hidden from agents: as if it did not exist, like every read tool
    if (policy.isHiddenFromMcp) return { kind: "refuse", reason: "không tìm thấy hội thoại" };
    const owner = ListAccountsUseCase.execute(this.deps.db).find((a) => a.id === conv.accountId);
    let anchor: AgentWriteContext["anchor"] = null;
    if (req.action === "send_message" && req.inResponseTo) anchor = this.textCheck.anchor(conv, req.inResponseTo, owner?.zaloUid ?? null);
    return SendPolicyRuleService.agentWriteDecision(policy, { action: req.action, threadType: conv.threadType, conversationId: conv.id, conversationName: conv.name, anchor });
  }

  /** Hand an agent's send_message to messaging/drafts (through OutboundDeps.saveAsDraft); refused when no store is wired. */
  private saveAsDraft(req: Extract<OutboundRequest, { action: "send_message" }>, conv: Conversation, prepared: Prepared): OutboundResult {
    if (!this.deps.saveAsDraft) throw new OutboundRefusedError(`hội thoại "${conv.name}" ở chế độ Chỉ nháp mà tiến trình này không lưu được nháp`);
    const draft = this.deps.saveAsDraft({
      conversationId: conv.id, text: req.text, mentions: req.mentions, quoteMessageId: req.quote?.id ?? null,
      inResponseToMessageId: req.inResponseTo?.id ?? null, clientLabel: this.deps.clientLabel ?? null,
    });
    this.deps.log.info(`send_message vào hội thoại ${conv.id} thành nháp ${draft.draftId} chờ chủ tài khoản duyệt`);
    return {
      status: "drafted", attemptId: null, action: "send_message", preview: prepared.preview, draft,
      reason: "Hội thoại này để chủ tài khoản duyệt trước khi gửi: tin đã được lưu thành nháp, chưa gửi. Chủ tài khoản sẽ gửi, sửa hoặc bỏ; "
        + "xem kết quả bằng list_drafts. (Saved as a draft for the owner to approve; not sent yet.)",
    };
  }

  // ---------------------------------------------------------------------------------------------

  /**
   * Whether this conversation is the account's linked "Cloud của tôi" thread (`OutboundDeps.isLinkedCloudThread`, or by
   * default the 1-1 thread recorded in `cloud_threads`, which this domain owns), and whether the owner confirmed it.
   * A link not confirmed may be a person's chat: `system` cannot post there yet, and no other origin can write there either.
   */
  private cloudLinkOf(conv: Conversation): { isLinked: boolean; isConfirmed: boolean } {
    if (this.deps.isLinkedCloudThread) {
      const isLinked = this.deps.isLinkedCloudThread(conv);
      return { isLinked, isConfirmed: isLinked };
    }
    const cloud = new CloudThreadRepository(this.deps.db).get(conv.accountId);
    const isLinked = conv.threadType === "user" && cloud !== null && conv.zaloThreadId === cloud.zaloThreadId;
    return { isLinked, isConfirmed: isLinked && cloud?.confirmedAt != null };
  }

  /**
   * "Cloud của tôi" is where the owner approves drafts (ADR-0007 §6 step 3, a hard rule): only Zano-relay's own `system`
   * posts go there, so no agent or owner origin can post, react, recall or mark read in the approval channel. The
   * account's own uid is refused for every origin (Zalo refuses it anyway, code 114, spike S1).
   */
  private cloudRefusal(conv: Conversation, origin: SendOrigin, isCloud: boolean): string | null {
    const account = ListAccountsUseCase.execute(this.deps.db).find((a) => a.id === conv.accountId);
    const isOwnUid = conv.threadType === "user" && account !== undefined && conv.zaloThreadId === account.zaloUid;
    if (isOwnUid) return "không gửi vào hội thoại với chính tài khoản này";
    if (isCloud && origin !== "system") return "\"Cloud của tôi\" của chủ tài khoản là kênh duyệt nháp: chỉ Zano-relay ghi vào đó, agent không gửi hay thao tác được";
    return null;
  }

  /** Tool arguments for the audit row: ids and text, never file bytes. */
  private redact(req: OutboundRequest): Record<string, unknown> {
    switch (req.action) {
      case "send_message": return {
        text: req.text, mentions: req.mentions, quote_message_id: req.quote?.id ?? null,
        ...(req.inResponseTo ? { in_response_to_message_id: req.inResponseTo.id } : {}), dry_run: req.dryRun,
      };
      case "send_image": return { path: req.path, caption: req.caption, dry_run: req.dryRun };
      case "send_file": return { path: req.path, dry_run: req.dryRun };
      case "react_to_message": return { message_id: req.message.id, reaction: req.reaction, dry_run: req.dryRun };
      case "undo_message": return { message_id: req.message.id, dry_run: req.dryRun };
      case "mark_conversation_read": return { conversation_id: req.conversation.id, dry_run: req.dryRun };
    }
  }

  private prepare(req: OutboundRequest, conv: Conversation): Prepared {
    const threadType = conv.threadType === "group" ? THREAD_GROUP : THREAD_USER;
    switch (req.action) {
      case "send_message": return this.prepareText(req.text, req.mentions, req.quote, conv, threadType);
      case "send_image": return this.prepareUpload(req.path, req.caption, conv, threadType, "image");
      case "send_file": return this.prepareUpload(req.path, "", conv, threadType, "file");
      case "react_to_message": {
        const ref = this.refOf(req.message);
        const icon = SendPolicyService.reactionIcon(req.reaction);
        return {
          preview: { conversation_id: conv.id, message_id: req.message.id, reaction: req.reaction },
          run: async (c) => {
            await c.addReaction(icon, ref, conv.zaloThreadId, threadType);
            return { messageId: req.message.id, resultMsgId: null };
          },
        };
      }
      case "undo_message": {
        if (!req.message.isSelf) throw new OutboundRefusedError("chỉ thu hồi được tin nhắn do chính tài khoản này gửi");
        if (req.message.isUndone) throw new OutboundRefusedError("tin nhắn đã được thu hồi rồi");
        const ref = this.refOf(req.message);
        return {
          preview: { conversation_id: conv.id, message_id: req.message.id, text: req.message.contentText },
          run: async (c) => {
            await c.undo(ref, conv.zaloThreadId, threadType);
            // record it now so every reader sees it at once; the listener's undo event later adds its own event row
            new IngestPayloadUseCase(this.deps.db, conv.accountId, () => this.deps.now()).undo({
              threadType: conv.threadType, zaloThreadId: conv.zaloThreadId, actorUid: c.ownId, targetMsgId: ref.msgId,
              targetCliMsgId: ref.cliMsgId, eventMsgId: `undo:${ref.msgId}`, occurredAt: this.deps.now(), raw: { via: "mcp", target: ref },
            });
            return { messageId: req.message.id, resultMsgId: null };
          },
        };
      }
      case "mark_conversation_read": {
        const latest = this.messages.listMessagePage(conv.id, { limit: 20, before: null, since: null, until: null, includeUndone: false })
          .find((m) => !m.isSelf);
        if (!latest) throw new OutboundRefusedError("hội thoại không có tin nhắn đến nào để đánh dấu đã đọc");
        const raw = this.messages.rawPayload(latest.id);
        if (!RawMessageService.isRawTMessage(raw) || typeof raw.idTo !== "string") {
          throw new OutboundRefusedError("tin nhắn mới nhất không có dữ liệu gốc từ listener/cloud để đánh dấu đã đọc");
        }
        const seen: SendSeenEventMessageParams = {
          msgId: raw.msgId, cliMsgId: raw.cliMsgId, uidFrom: raw.uidFrom, idTo: raw.idTo, msgType: raw.msgType,
          st: raw.st ?? 0, at: raw.at ?? 0, cmd: raw.cmd ?? 0, ts: raw.ts,
        };
        return {
          preview: { conversation_id: conv.id, up_to_message_id: latest.id },
          run: async (c) => {
            await c.sendSeenEvent([seen], threadType);
            return { messageId: latest.id, resultMsgId: null };
          },
        };
      }
    }
  }

  /** msgId + cliMsgId of a stored message, as zca-js needs them for react / undo. */
  private refOf(m: StoredMessage): { msgId: string; cliMsgId: string } {
    if (m.msgId.startsWith("cli:")) throw new OutboundRefusedError("tin nhắn chưa có msgId thật từ Zalo");
    const raw = this.messages.rawPayload(m.id);
    const cli = m.cliMsgId ?? (RawMessageService.isRawTMessage(raw) ? raw.cliMsgId : null);
    if (!cli) {
      throw new OutboundRefusedError("thiếu cliMsgId của tin nhắn (tin vừa gửi chỉ có cliMsgId khi listener nhận lại bản echo; chạy daemon rồi thử lại)");
    }
    return { msgId: m.msgId, cliMsgId: cli };
  }

  private prepareText(text: string, mentionRefs: string[], quote: StoredMessage | null, conv: Conversation, threadType: number): Prepared {
    const mentions = this.textCheck.mentions(text, mentionRefs, conv);
    const q = quote ? this.textCheck.quote(quote, conv) : null;
    const content: ZaloMessageContent = {
      msg: text,
      ...(mentions.length ? { mentions: mentions.map((m) => ({ uid: m.uid, pos: m.pos, len: m.len })) } : {}),
      ...(q ? { quote: q } : {}),
    };
    return {
      preview: { conversation_id: conv.id, conversation: conv.name, text, mentions: mentions.map((m) => m.uid), quote_message_id: quote?.id ?? null },
      run: async (c) => {
        const res = await c.sendMessage(content, conv.zaloThreadId, threadType);
        const msgId = res.message?.msgId;
        if (msgId === undefined) throw new Error("Zalo không trả về msgId");
        const messageId = this.persistSent(conv, c.ownId, String(msgId), {
          msgType: "webchat", kind: "text", contentText: text, mentions,
          quote: quote ? { msgId: quote.msgId, cliMsgId: quote.cliMsgId, senderUid: quote.senderZaloUid, text: quote.contentText } : null,
        });
        return { messageId, resultMsgId: String(msgId) };
      },
    };
  }

  private prepareUpload(p: string, caption: string, conv: Conversation, threadType: number, mode: "image" | "file"): Prepared {
    const { real, bytes } = UploadFileAdapter.read(p, this.deps.send.uploadDirs, this.deps.maxFileBytes);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const fmt = ImageProbeService.format(bytes.subarray(0, 64));
    let filename: `${string}.${string}`;
    let metadata: { totalSize: number; width?: number; height?: number } = { totalSize: bytes.length };
    let timeoutMs: number | null = null;
    if (mode === "image") {
      if (fmt === null) throw new OutboundRefusedError("send_image chỉ nhận ảnh JPEG, PNG, WebP hoặc GIF (nội dung tệp được kiểm tra); tệp khác dùng send_file");
      filename = `${sha256.slice(0, 16)}.${IMAGE_EXT[fmt]}`;
      const dim = ImageProbeService.dimensions(bytes);
      // zca-js sends a GIF over HTTP with its pixel size (sendMessage.js, sendGif); without it Zalo shows nothing
      if (!dim && fmt === "gif") throw new OutboundRefusedError("không đọc được kích thước ảnh GIF");
      if (dim) metadata = { ...metadata, width: dim.width, height: dim.height };
    } else {
      if (fmt !== null) throw new OutboundRefusedError("đây là ảnh; dùng send_image");
      const base = path.basename(real);
      const m = /^(.+)\.([A-Za-z0-9]{1,10})$/.exec(base);
      if (!m) throw new OutboundRefusedError("tên tệp cần có phần mở rộng (vd. .pdf)");
      filename = base as `${string}.${string}`;
      // video/other uploads complete over the websocket (zca-js uploadAttachment.js waits for the
      // upload callback and never times out), so only a connected listener lease holder can finish them
      if (!this.deps.listenerReady()) {
        throw new OutboundRefusedError("send_file cần listener đang kết nối: Zalo báo tải tệp xong qua websocket, nên chỉ chạy trong daemon (tiến trình nghe tin nền). "
          + "Bật http.enabled trong config.yaml, khởi động lại tiến trình nghe tin nền, rồi cho agent gọi MCP qua HTTP thay vì stdio");
      }
      timeoutMs = this.deps.uploadTimeoutMs ?? UPLOAD_CONFIRM_TIMEOUT_MS;
    }
    const content: ZaloMessageContent = { msg: caption, attachments: [{ data: bytes, filename, metadata }] };
    return {
      preview: { conversation_id: conv.id, conversation: conv.name, file: path.basename(real), size_bytes: bytes.length, sha256, ...(caption ? { caption } : {}) },
      run: async (c) => {
        const sending = c.sendMessage(content, conv.zaloThreadId, threadType);
        const res = timeoutMs === null ? await sending : await withTimeout(sending, timeoutMs,
          `Zalo chưa xác nhận tải tệp sau ${Math.round(timeoutMs / 1000)}s; tệp CÓ THỂ đã được gửi (may have been sent): xem hội thoại trước khi gửi lại`);
        const first = res.attachment[0]?.msgId ?? res.message?.msgId;
        if (first === undefined) throw new Error("Zalo không trả về msgId");
        const messageId = this.persistSent(conv, c.ownId, String(first), {
          msgType: mode === "image" ? (fmt === "gif" ? "chat.gif" : "chat.photo") : "share.file", kind: mode === "image" ? (fmt === "gif" ? "gif" : "photo") : "file",
          contentText: caption || (mode === "file" ? path.basename(real) : null), mentions: [], quote: null,
        });
        return { messageId, resultMsgId: String(first) };
      },
    };
  }

  /** Store what this process just sent (source 'sent'); the listener's echo outranks and completes it. */
  private persistSent(conv: Conversation, ownUid: string, msgId: string, m: Pick<Message, "msgType" | "kind" | "contentText" | "mentions" | "quote">): number | null {
    const now = this.deps.now();
    const msg: Message = {
      threadType: conv.threadType, zaloThreadId: conv.zaloThreadId, senderUid: ownUid, senderName: null, msgId, cliMsgId: null,
      msgType: m.msgType, kind: m.kind, contentText: m.contentText, contentJson: null, quote: m.quote, sentAt: now, isSelf: true, ttl: null,
      source: "sent", attachments: [], mentions: m.mentions, raw: { via: "mcp", msgId, sentAt: now },
    };
    try {
      new IngestPayloadUseCase(this.deps.db, conv.accountId, () => this.deps.now()).message(msg);
      return this.messages.storedMessagesByMsgId(msgId).find((x) => x.accountId === conv.accountId)?.id ?? null;
    } catch (err) {
      // the send already happened; a storage error must not turn it into a reported failure
      this.deps.log.warn(`đã gửi nhưng không lưu được tin ${msgId}: ${(err as Error).message}`);
      return null;
    }
  }
}

interface Prepared {
  preview: Record<string, unknown>;
  run(client: ZaloClient): Promise<{ messageId: number | null; resultMsgId: string | null }>;
}
