/**
 * The send mode of a conversation (ADR-0007 §6): `auto_send` (Cho phép: agents may send), `draft_only` (Chỉ nháp: agents
 * only propose drafts, the owner sends), `blocked` (Chặn: no ping, no write, no draft; agents can still read it).
 */
export const SEND_MODES = ["auto_send", "draft_only", "blocked"] as const;
export type SendMode = (typeof SEND_MODES)[number];

/**
 * When a group wakes agents and lets them act (ADR-0007 §6 step 5): `mention_only` only on a message that tags the owner
 * (@All does not count); `needs_answer` on every message, but without a tag an agent may only draft.
 */
export const GROUP_TRIGGERS = ["mention_only", "needs_answer"] as const;
export type GroupTrigger = (typeof GROUP_TRIGGERS)[number];

/** Who changed a permission: the one-time import of `send.allowlist`, the config page, or the CLI. Agents never can. */
export type SendPolicyChanger = "import" | "owner_ui" | "cli";

/**
 * The policy that applies to one conversation now: its own values where it has them, else the account's defaults for its
 * thread type. `groupTrigger` is null for a 1-1 conversation. `isExplicit*` say which values are its own.
 */
export interface SendPolicy {
  mode: SendMode;
  groupTrigger: GroupTrigger | null;
  isHiddenFromMcp: boolean;
  isExplicitMode: boolean;
  isExplicitTrigger: boolean;
}

/**
 * Defaults for conversations the owner has not set (owner decision 2026-12-12, ADR-0007 Q4): 1-1 `draft_only`; groups
 * `draft_only` with `mention_only`, so a group wakes agents only when the owner is tagged.
 */
export const BUILT_IN_SEND_POLICY_DEFAULT = { userMode: "draft_only", groupMode: "draft_only", groupTrigger: "mention_only" } as const satisfies {
  userMode: SendMode; groupMode: SendMode; groupTrigger: GroupTrigger;
};

/** A write sent an old `version` (another tab or the CLI changed it first). */
export class SendPolicyConflictError extends Error {
  override name = "SendPolicyConflictError";
}

/** A write the rules refuse (a group trigger on a 1-1 conversation, defaults not created yet). */
export class SendPolicyInvalidError extends Error {
  override name = "SendPolicyInvalidError";
}

/** The names the owner sees on the page and the CLI prints. */
export const SEND_MODE_LABELS: Record<SendMode, string> = { auto_send: "Cho phép", draft_only: "Chỉ nháp", blocked: "Chặn" };
export const GROUP_TRIGGER_LABELS: Record<GroupTrigger, string> = { mention_only: "Chỉ khi được tag", needs_answer: "Khi cần trả lời" };
