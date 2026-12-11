/** A text reply an agent proposed; only the owner sends it (contract schema Draft, ADR-0007 §7). */
export type DraftStatus = "pending" | "approved" | "sending" | "sent" | "failed" | "discarded" | "expired";
export type DraftListView = "open" | "closed";

export interface Draft {
  id: number;
  version: number;
  status: DraftStatus;
  conversation_id: number | null;
  thread_type?: "user" | "group";
  target_label?: string;
  /** what is (or was) sent: differs from original_text when the owner edited it */
  text: string;
  /** the agent's latest version */
  original_text?: string;
  reason?: string | null;
  client_label?: string | null;
  newer_message_count?: number;
  created_at: number;
  expires_at: number;
  decided_at?: number | null;
  decided_via?: "owner_ui" | "owner_zalo" | "mcp" | "auto" | "expiry" | null;
  discard_reason?: "owner" | "agent" | "owner_replied" | "blocked" | "replaced" | null;
  discard_note?: string | null;
}

export interface DraftContextMessage {
  message_id?: number;
  sender_name?: string | null;
  is_self?: boolean;
  text?: string | null;
  sent_at?: number;
}

export interface DraftDetail extends Draft {
  context_messages?: DraftContextMessage[];
}

export interface DraftPage {
  items: Draft[];
  next_cursor: string | null;
}

/** What the owner's send did: sent, a dry run, refused (limits…) or failed at Zalo. */
export interface DraftSendResult {
  draft: Draft;
  status: "sent" | "dry_run" | "refused" | "failed";
  reason?: string | null;
}

/** What the Nháp screen needs from the server; DraftApiAdapter implements it, tests hand in a fake. */
export interface DraftApi {
  listDrafts(instance: string, view: DraftListView, cursor: string | null): Promise<DraftPage>;
  getDraft(instance: string, draftId: number): Promise<DraftDetail>;
  sendDraft(instance: string, draftId: number, body: { version: number; text: string; confirm_stale: boolean }): Promise<DraftSendResult>;
  discardDraft(instance: string, draftId: number, body: { version: number; reason?: string }): Promise<Draft>;
}
