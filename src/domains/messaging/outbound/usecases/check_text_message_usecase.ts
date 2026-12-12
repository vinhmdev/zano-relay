import type { Db } from "../../../../core/database/database_adapter.ts";
import { TextMatchService } from "../../../../core/text/text_match_service.ts";
import type { SendMessageQuote } from "../../../../shared/zalo/zalo_client_model.ts";
import { ResolveGroupUseCase } from "../../../directory/groups/index.ts";
import type { Conversation } from "../../conversations/index.ts";
import { MessageRepository, type Mention, type StoredMessage } from "../../messages/index.ts";
import { OutboundRefusedError } from "../models/send_attempt_model.ts";
import { RawMessageService } from "../services/raw_message_service.ts";

/** How old the message a group write answers may be (ADR-0007 §6 step 5). */
const GROUP_ANCHOR_MAX_AGE_MS = 24 * 3_600_000;

/**
 * The checks a text message's mentions and quote must pass before it can go to Zalo: used by every send
 * (ExecuteOutboundActionUseCase) and ahead of time by messaging/drafts, so a draft the owner cannot send is refused
 * when the agent writes it, not when the owner clicks Gửi.
 */
export class CheckTextMessageUseCase {
  private readonly db: Db;
  private readonly messages: MessageRepository;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
    this.messages = new MessageRepository(db, now);
  }

  /**
   * The incoming message a write answers (`in_response_to`): another person's message of this conversation, in a group
   * one from the last 24 h. `mentionsOwner`: it tags the owner by uid; @All does not count (owner decision, ADR-0007 Q5).
   */
  anchor(conv: Conversation, m: StoredMessage, ownerUid: string | null): { messageId: number; mentionsOwner: boolean } {
    if (m.conversationId !== conv.id) throw new OutboundRefusedError("in_response_to thuộc hội thoại khác");
    if (m.isSelf) throw new OutboundRefusedError("in_response_to phải là tin nhắn người khác gửi đến");
    if (conv.threadType === "group" && this.now() - m.sentAt > GROUP_ANCHOR_MAX_AGE_MS) {
      throw new OutboundRefusedError(`in_response_to (tin ${m.id}) cũ hơn 24 giờ; trong nhóm chỉ trả lời tin nhắn của 24 giờ qua`);
    }
    return { messageId: m.id, mentionsOwner: ownerUid !== null && m.mentions.some((x) => !x.isAll && x.zaloUid === ownerUid) };
  }

  /** Why this text message cannot be sent, or null when its mentions and quote pass. */
  refusal(conv: Conversation, text: string, members: string[], quote: StoredMessage | null): string | null {
    try {
      this.mentions(text, members, conv);
      if (quote) this.quote(quote, conv);
      return null;
    } catch (err) {
      if (err instanceof OutboundRefusedError) return err.message;
      throw err;
    }
  }

  /** The mention entries whose `@<entry>` still stands on its own in the text (an edit may have removed one). */
  mentionsInText(text: string, members: readonly string[]): string[] {
    return members.filter((ref) => RawMessageService.tokenIndex(text, `@${ref}`, 0) >= 0);
  }

  /** The zca-js quote of a stored message: only one with a raw listener or cloud payload can be quoted. */
  quote(m: StoredMessage, conv: Conversation): SendMessageQuote {
    if (m.conversationId !== conv.id) throw new OutboundRefusedError("tin được trích dẫn thuộc hội thoại khác");
    const raw = this.messages.rawPayload(m.id);
    if (!RawMessageService.isRawTMessage(raw)) throw new OutboundRefusedError("chỉ trích dẫn được tin nhắn nhận qua listener hoặc cloud history (có dữ liệu gốc)");
    return {
      content: raw.content as SendMessageQuote["content"], msgType: raw.msgType,
      propertyExt: raw.propertyExt as SendMessageQuote["propertyExt"], uidFrom: raw.uidFrom, msgId: raw.msgId, cliMsgId: raw.cliMsgId,
      ts: String(raw.ts), ttl: raw.ttl ?? 0,
    };
  }

  /**
   * `@<member>` tokens in the text → Zalo mentions (groups only). Each entry takes the next
   * occurrence of its token after the previous one of the same token, and the token must end at a
   * non-letter, so "@An" never lands inside "@Anh" and a repeated mention links every occurrence.
   */
  mentions(text: string, members: string[], conv: Conversation): Mention[] {
    if (members.length === 0) return [];
    if (conv.threadType !== "group" || conv.groupId === null) throw new OutboundRefusedError("chỉ nhắc tên (mention) được trong nhóm");
    const roster = new ResolveGroupUseCase(this.db).members(conv.groupId, { activeOnly: true, limit: 10_000, offset: 0 });
    const nextFrom = new Map<string, number>();
    const mentions = members.map((ref) => {
      const token = `@${ref}`;
      const pos = RawMessageService.tokenIndex(text, token, nextFrom.get(token) ?? 0);
      if (pos < 0) {
        throw new OutboundRefusedError(nextFrom.has(token)
          ? `text chỉ có ít lần "${token}" hơn số lần mention "${ref}"`
          : `text phải chứa "${token}" (đứng riêng, không dính chữ phía sau) cho mention "${ref}"`);
      }
      nextFrom.set(token, pos + token.length);
      const exact = roster.filter((x) => x.zaloUid === ref);
      const byName = exact.length ? exact : roster.filter((x) => TextMatchService.fold(x.name) === TextMatchService.fold(ref));
      if (byName.length !== 1 || !byName[0]) {
        throw new OutboundRefusedError(byName.length ? `mention "${ref}" khớp nhiều thành viên: ${byName.slice(0, 5).map((x) => `${x.name} (${x.zaloUid})`).join(", ")}` : `"${ref}" không phải thành viên nhóm`);
      }
      return { uid: byName[0].zaloUid, pos, len: token.length, type: null };
    });
    return mentions.sort((x, y) => x.pos - y.pos);
  }
}
