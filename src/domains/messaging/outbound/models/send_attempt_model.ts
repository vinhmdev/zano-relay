import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";

/** Every write an agent can ask for. Stored in `send_attempts.action`. */
export type OutboundAction = "send_message" | "send_image" | "send_file" | "react_to_message" | "undo_message" | "mark_conversation_read";

/**
 * Who asked for a write (ADR-0007 §6). `mcp`: an agent's tool call. `owner_ui`: the owner sent a draft on the config
 * page (that click is the approval). `owner_zalo`: the owner approved a draft by replying in "Cloud của tôi".
 * `system`: the daemon's own posts to "Cloud của tôi" (draft notices and answers), the only origin that may write there.
 */
export type SendOrigin = "mcp" | "owner_ui" | "owner_zalo" | "system";

/** pending → sent | failed; dry_run and refused are final at insert. */
export type SendAttemptStatus = "pending" | "sent" | "dry_run" | "refused" | "failed";

/** What an attempt targets and asked for (request is already redacted: no file bytes). */
export interface SendAttemptInput {
  accountId: number | null;
  action: OutboundAction;
  conversationId: number | null;
  threadType: ThreadType | null;
  zaloThreadId: string | null;
  targetLabel: string | null;
  messageId: number | null;
  request: Record<string, unknown>;
  /** default `mcp` */
  origin?: SendOrigin;
  /** the draft this attempt sends (origins owner_ui, owner_zalo) or is about (system) */
  draftId?: number | null;
}

/** One audited write attempt. Stored in `send_attempts`. */
export interface SendAttempt extends Omit<SendAttemptInput, "request"> {
  id: number;
  status: SendAttemptStatus;
  resultMsgId: string | null;
  reason: string | null;
  requestJson: string;
  pid: number;
  createdAt: number;
  finishedAt: number | null;
}

/** Which attempts the send log shows; null = any. */
export interface SendAttemptFilter {
  action: OutboundAction | null;
  status: SendAttemptStatus | null;
  origin: SendOrigin | null;
  conversationId: number | null;
}

/** Sends per account across every process; pending, sent and failed attempts count. */
export interface SendLimits {
  perMinute: number;
  perHour: number;
}

export type ReserveResult = { ok: true; attemptId: number } | { ok: false; attemptId: number; reason: string };

/** A write the policy refuses (allowlist, limits, wrong account, bad file…); recorded as a `refused` attempt. */
export class OutboundRefusedError extends Error {
  override name = "OutboundRefusedError";
}
