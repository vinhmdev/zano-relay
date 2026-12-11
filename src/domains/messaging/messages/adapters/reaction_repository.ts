import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Reaction } from "../models/reaction_model.ts";

/** Owns `reactions`. */
export class ReactionRepository {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  /** Returns true when the reaction row was new. */
  insertReaction(accountId: number, conversationId: number, reactorContactId: number | null, r: Reaction): boolean {
    const res = this.db.prepare(`
      INSERT INTO reactions (account_id, conversation_id, message_id, target_msg_id, target_cli_msg_id, reactor_user_id, reactor_zalo_uid,
                             icon, reaction_type, event_msg_id, reacted_at, raw_json, created_at)
      VALUES (:acc, :conv, (SELECT id FROM messages WHERE account_id = :acc AND msg_id = :target), :target, :target_cli, :reactor, :reactor_uid,
              :icon, :rtype, :event, :at, :raw, :t)
      ON CONFLICT (account_id, event_msg_id, target_msg_id) DO NOTHING`).run({
      acc: accountId, conv: conversationId, target: r.targetMsgId, target_cli: r.targetCliMsgId, reactor: reactorContactId,
      reactor_uid: r.reactorUid, icon: r.icon, rtype: r.reactionType, event: r.eventMsgId, at: r.reactedAt, raw: JSON.stringify(r.raw), t: this.now(),
    });
    return Number(res.changes) > 0;
  }
}
