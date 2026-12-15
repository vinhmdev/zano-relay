/** One write Zano-relay tried, whoever asked and however it ended (contract schema SendAttempt, ADR-0007 §12 item 6). */
export type SendAttemptAction = "send_message" | "send_image" | "send_file" | "react_to_message" | "undo_message" | "mark_conversation_read";
export type SendAttemptStatus = "pending" | "sent" | "dry_run" | "refused" | "failed";
export type SendOrigin = "mcp" | "owner_ui" | "owner_zalo" | "system";

export interface SendAttempt {
  id: number;
  action: SendAttemptAction;
  status: SendAttemptStatus;
  origin: SendOrigin;
  /** null when it was refused before its conversation was known */
  conversation_id: number | null;
  thread_type: "user" | "group" | null;
  target_label: string | null;
  draft_id: number | null;
  reason: string | null;
  /** the redacted tool arguments; `text` is the message of a send_message */
  request: Record<string, unknown>;
  created_at: number;
  finished_at: number | null;
}

export interface SendAttemptFilter {
  action: SendAttemptAction | null;
  status: SendAttemptStatus | null;
  origin: SendOrigin | null;
  /** one conversation, picked from a row */
  conversation: { id: number; label: string } | null;
}

export interface SendAttemptPage {
  items: SendAttempt[];
  next_cursor: string | null;
}

/** What the log needs from the server; SendAttemptApiAdapter implements it, tests hand in a fake. */
export interface SendAttemptApi {
  listSendAttempts(instance: string, filter: SendAttemptFilter, cursor: string | null): Promise<SendAttemptPage>;
}
