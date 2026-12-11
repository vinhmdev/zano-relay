import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Resolution } from "../../../../shared/lookup/resolution_model.ts";
import { MessageRepository } from "../adapters/message_repository.ts";
import type { StoredMessage } from "../models/stored_message_model.ts";

/**
 * A message by internal id ("1234", as returned by every tool) or by Zalo msgId / cliMsgId
 * (several accounts, or a cliMsgId shared by two senders, can make that ambiguous).
 */
export class GetMessageUseCase {
  private readonly messages: MessageRepository;

  constructor(db: Db) {
    this.messages = new MessageRepository(db);
  }

  execute(ref: string | number): Resolution<StoredMessage> {
    const s = String(ref).trim();
    if (/^\d{1,11}$/.test(s)) {
      const m = this.messages.getStoredMessage(Number(s));
      if (m) return { status: "found", value: m };
    }
    const byZalo = this.messages.storedMessagesByMsgId(s);
    if (byZalo.length === 1 && byZalo[0]) return { status: "found", value: byZalo[0] };
    if (byZalo.length > 1) return { status: "ambiguous", candidates: byZalo };
    return { status: "not_found" };
  }

  /** The original zca-js payload (raw_json). */
  rawPayload(messageId: number): unknown {
    return this.messages.rawPayload(messageId);
  }
}
