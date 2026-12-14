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
  /** 3 characters, shown in the "Cloud của tôi" notice (ADR-0007 §7.3) */
  short_code?: string;
  /** its notice in "Cloud của tôi": none yet, its own notice, named in a digest, or one Zalo did not take (tried again) */
  cloud_notice_status?: "none" | "sent" | "digest" | "failed";
  /** when the daemon posted this draft to "Cloud của tôi"; null before (or with the Cloud review off) */
  cloud_notice_at?: number | null;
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

/**
 * Where linking "Cloud của tôi" stands: the daemon learns that thread from one line the owner types there ("Zano K7M4"),
 * never from a guess.
 */
export interface CloudLink {
  /**
   * confirming: linked, waiting for the owner to confirm here that the named thread is "Cloud của tôi" (nothing is posted
   * there before); foreign: linked, but someone else wrote in that thread since, so nothing is posted there until the owner unlinks
   */
  state: "linked" | "confirming" | "foreign" | "waiting" | "none";
  /** while waiting: the line to type in "Cloud của tôi"; while confirming: the line typed in the linked thread */
  line: string | null;
  linked_at: number | null;
  /** linked, confirming or foreign: the linked thread's name; null when none is known */
  thread_name: string | null;
}

/** The Cloud review switch as config.yaml says now (`cloud_review.enabled`, ADR-0007 §7.2), and the Cloud link. */
export interface CloudReviewSettings {
  is_enabled: boolean;
  is_dry_run: boolean;
  config_file: string;
  /** why config.yaml cannot be read now; the daemon then treats the switch as off */
  config_problem: string | null;
  link: CloudLink;
}

/** What the Nháp screen needs from the server; DraftApiAdapter implements it, tests hand in a fake. */
export interface DraftApi {
  listDrafts(instance: string, view: DraftListView, cursor: string | null): Promise<DraftPage>;
  getDraft(instance: string, draftId: number): Promise<DraftDetail>;
  sendDraft(instance: string, draftId: number, body: { version: number; text: string; confirm_stale: boolean }): Promise<DraftSendResult>;
  discardDraft(instance: string, draftId: number, body: { version: number; reason?: string }): Promise<Draft>;
  getCloudReview(instance: string): Promise<CloudReviewSettings>;
  setCloudReview(instance: string, isEnabled: boolean): Promise<CloudReviewSettings>;
  /** "Bỏ nối": forget the linked thread; while the switch is on a new link code opens */
  unlinkCloud(instance: string): Promise<CloudReviewSettings>;
  /** The owner says the linked thread is "Cloud của tôi": notices may go there from now on */
  confirmCloudLink(instance: string, linkedAt: number): Promise<CloudReviewSettings>;
}
