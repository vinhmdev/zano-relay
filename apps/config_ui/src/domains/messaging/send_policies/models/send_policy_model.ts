/** Cho phép, Chỉ nháp, Chặn (contract SendMode, ADR-0007 §6). */
export type SendMode = "auto_send" | "draft_only" | "blocked";
/** Groups: act only when the owner is tagged, or on every message (without a tag only drafts). */
export type GroupTrigger = "mention_only" | "needs_answer";

/** What agents may do in one conversation: its mode, for a group when they act, and whether they see it at all. */
export interface SendPolicy {
  mode: SendMode;
  group_trigger?: GroupTrigger | null;
  /** "Ẩn khỏi agent" */
  is_hidden_from_mcp: boolean;
}

/** One conversation with its effective policy (contract ConversationPolicyRow). */
export interface ConversationPolicyRow extends SendPolicy {
  conversation_id: number;
  thread_type: "user" | "group";
  zalo_thread_id: string;
  name: string;
  last_message_at?: number | null;
  /** false: the default mode for its type applies */
  is_explicit: boolean;
  is_trigger_explicit?: boolean;
  /** the owner's own "Cloud của tôi": agents never write there */
  is_owner_cloud?: boolean;
  /** the conversation's own row; null when it has none */
  version?: number | null;
  discarded_draft_count?: number;
}

export interface ConversationPolicyPage {
  items: ConversationPolicyRow[];
  total: number;
  next_cursor: string | null;
}

/** What one change sends; a field left out keeps its value, null goes back to the default. */
export interface ConversationPolicyUpdate {
  version: number | null;
  mode?: SendMode | null;
  group_trigger?: GroupTrigger | null;
  is_hidden_from_mcp?: boolean;
}

/** One permission change (contract PolicyChange). */
export interface PolicyChange {
  id?: number;
  subject?: "send_policy_defaults" | "conversation_policy";
  thread_type?: "user" | "group" | null;
  target_label?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  changed_by?: "import" | "owner_ui" | "cli";
  changed_at?: number;
}

/** The defaults for conversations without their own mode, and the read-only send values (contract SendSettings). */
export interface SendPolicyDefaults {
  version: number;
  default_user_mode: SendMode;
  default_group_mode: SendMode;
  default_group_trigger: GroupTrigger;
  is_send_enabled: boolean;
  is_allowlist_ignored: boolean;
  config: { is_dry_run: boolean; per_minute: number; per_hour: number; config_file: string };
}

export interface ConversationPolicyFilter {
  query: string;
  threadType: "user" | "group" | null;
  mode: SendMode | null;
  isHiddenOnly: boolean;
}

/** What the Quyền gửi screen needs from the server; SendPolicyApiAdapter implements it, tests hand in a fake. */
export interface SendPolicyApi {
  listConversations(instance: string, filter: ConversationPolicyFilter, cursor: string | null): Promise<ConversationPolicyPage>;
  setPolicy(instance: string, conversationId: number, update: ConversationPolicyUpdate): Promise<ConversationPolicyRow>;
  listChanges(instance: string, cursor: string | null): Promise<{ items: PolicyChange[]; next_cursor: string | null }>;
  getDefaults(instance: string): Promise<SendPolicyDefaults>;
  setDefaults(instance: string, update: { version: number; default_user_mode: SendMode; default_group_mode: SendMode; default_group_trigger: GroupTrigger }): Promise<SendPolicyDefaults>;
}
