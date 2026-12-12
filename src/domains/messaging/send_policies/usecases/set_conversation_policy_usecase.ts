import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { ConversationPolicyRepository, type ConversationPolicyValues } from "../adapters/conversation_policy_repository.ts";
import { SendPolicyChangeRepository } from "../adapters/send_policy_change_repository.ts";
import type { ConversationPolicy, ConversationPolicyChange, ConversationPolicyKey } from "../models/conversation_policy_model.ts";
import { SendPolicyConflictError, SendPolicyInvalidError, type SendPolicyChanger } from "../models/send_policy_model.ts";

export interface SetConversationPolicyInput {
  key: ConversationPolicyKey;
  /** the conversation's name now, for the history */
  targetLabel: string;
  change: ConversationPolicyChange;
  /** the row's version the writer read; null when it read no row (the default applied) */
  version: number | null;
  by: SendPolicyChanger;
}

export interface SetConversationPolicyResult {
  /** the row now; null when nothing of its own is left (back to the default, not hidden) */
  policy: ConversationPolicy | null;
  /** false when the values were already these (nothing written, no history row) */
  isChanged: boolean;
}

const snapshot = (v: ConversationPolicyValues | null): Record<string, unknown> | null => v === null ? null
  : { mode: v.mode, group_trigger: v.groupTrigger, is_hidden_from_mcp: v.isHiddenFromMcp };

/**
 * The owner sets a conversation's mode, group trigger or "Ẩn khỏi agent" (config page, CLI). In one BEGIN IMMEDIATE: the
 * version must match what the writer read (409 otherwise), the row is written (deleted when nothing of its own is left)
 * and the change goes into the history. Every process reads it at its next write or ping. Discarding the drafts of a
 * conversation set to `blocked` is the caller's step (messaging/drafts, wired in bootstrap).
 */
export class SetConversationPolicyUseCase {
  private readonly db: Db;
  private readonly rows: ConversationPolicyRepository;
  private readonly history: SendPolicyChangeRepository;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.rows = new ConversationPolicyRepository(db, now);
    this.history = new SendPolicyChangeRepository(db, now);
  }

  execute(input: SetConversationPolicyInput): SetConversationPolicyResult {
    const { key, change } = input;
    if (key.threadType === "user" && change.groupTrigger != null) throw new SendPolicyInvalidError("hội thoại 1-1 không có điều kiện nhóm (group_trigger)");
    return DatabaseAdapter.transaction(this.db, () => {
      const current = this.rows.get(key);
      if ((current?.version ?? null) !== input.version) {
        throw new SendPolicyConflictError(current === null
          ? "hội thoại không còn quyền riêng (đã về mặc định); đọc lại rồi thử lại"
          : `quyền của hội thoại đã đổi (version ${current.version}, không phải ${input.version ?? "trống"}); đọc lại rồi thử lại`);
      }
      const before: ConversationPolicyValues | null = current
        ? { mode: current.mode, groupTrigger: current.groupTrigger, isHiddenFromMcp: current.isHiddenFromMcp } : null;
      const next: ConversationPolicyValues = {
        mode: change.mode === undefined ? (before?.mode ?? null) : change.mode,
        groupTrigger: change.groupTrigger === undefined ? (before?.groupTrigger ?? null) : change.groupTrigger,
        isHiddenFromMcp: change.isHiddenFromMcp ?? before?.isHiddenFromMcp ?? false,
      };
      const isEmpty = next.mode === null && next.groupTrigger === null && !next.isHiddenFromMcp;
      const after = isEmpty ? null : next;
      if (JSON.stringify(snapshot(before)) === JSON.stringify(snapshot(after))) return { policy: current, isChanged: false };
      let policy: ConversationPolicy | null;
      if (current === null) policy = this.rows.insert(key, next, input.by);
      else if (isEmpty) {
        this.rows.delete(current.id, current.version);
        policy = null;
      } else {
        this.rows.update(current.id, current.version, next, input.by);
        policy = this.rows.get(key);
      }
      this.history.insert({
        accountId: key.accountId, subject: "conversation_policy", threadType: key.threadType, zaloThreadId: key.zaloThreadId,
        targetLabel: input.targetLabel, before: snapshot(before), after: snapshot(after), changedBy: input.by,
      });
      return { policy, isChanged: true };
    });
  }
}
