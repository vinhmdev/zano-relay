import type { Db } from "../../core/database/database_adapter.ts";
import type { ReadOnlyDatabaseState } from "../../core/database/read_only_database_adapter.ts";
import type { DownloadPolicy } from "../../core/network/https_download_adapter.ts";
import type { Logger } from "../../core/logging/logger_adapter.ts";
import type { ResolvedConfig } from "../config/app_config.ts";
import type { ZaloClient } from "../zalo/zalo_client_model.ts";

/** Something that spaces Zalo API calls (RateLimiterService or SharedPacingAdapter). */
export interface Pacer {
  wait(): Promise<void>;
}

/**
 * An agent's send_message that Zano-relay saves as a draft for the owner instead of sending (Chỉ nháp, or a needs_answer
 * group without a tag of the owner; ADR-0007 "Send modes, as built"). Ids are local (conversations.id, messages.id).
 */
export interface AgentDraftRequest {
  conversationId: number;
  text: string;
  mentions: string[];
  quoteMessageId: number | null;
  inResponseToMessageId: number | null;
  /** the MCP client's name, when it gave one */
  clientLabel: string | null;
}

/** The draft an AgentDraftRequest became. */
export interface AgentDraftReceipt {
  draftId: number;
  expiresAt: number;
}

/** The listener as seen from a tool: only the daemon process owns one; stdio instances never do. */
export interface ListenerControl {
  /** true only in the process that holds the listener lease and has a started listener */
  ownedHere(): boolean;
  /** owned here AND the socket is connected with its cipher key, so websocket-completed work (file uploads) can finish */
  ready(): boolean;
  /** Ask the owned listener for messages newer than the newest stored ones. false when not owned here. */
  requestCatchUp(): boolean;
}

/**
 * What bootstrap hands every feature's MCP tool handler. One context per process; it outlives the
 * McpServer instances (the HTTP transport creates one server per session).
 */
export interface McpToolContext {
  readonly db: Db;
  readonly config: ResolvedConfig;
  readonly log: Logger;
  now(): number;
  /** Log in with the saved session (once, lazily). Rejects when there is no session yet. */
  zalo(): Promise<ZaloClient>;
  /** The pacer for Zalo calls of this account, shared through SQLite with every other process. */
  pacer(ownUid: string): Pacer;
  readonly listener: ListenerControl;
  /**
   * `mcp --read-only`: the database is opened read-only and only read tools (annotation readOnlyHint) are registered:
   * no sync, no media download, no write tool even when send.enabled.
   */
  readonly isReadOnly?: boolean;
  /** `mcp --read-only`: how the archive is read now (a snapshot may miss commits still in -wal). Unset: a normal connection. */
  archiveState?(): ReadOnlyDatabaseState;
  /** Which media URLs may be downloaded. Production leaves it unset (https only); tests admit a local server. */
  readonly downloadPolicy?: DownloadPolicy;
  /** send_file's wait for Zalo's upload confirmation. Production leaves it unset (2 minutes); tests shorten it. */
  readonly uploadTimeoutMs?: number;
  /**
   * The conversations (local ids) the owner hid from agents ("Ẩn khỏi agent", messaging/send_policies): every read tool
   * treats them as missing. Read from the database on every call; composed in bootstrap. Unset: none hidden.
   */
  hiddenConversationIds?(): ReadonlySet<number>;
  /** The same conversations by Zalo thread id (a group's is its Zalo group id), for directory tools that list groups. */
  hiddenZaloThreadIds?(): ReadonlySet<string>;
  /**
   * The Zalo uids of the accounts behind the owner's linked "Cloud của tôi" threads (a 1-1 thread's id is the peer's
   * uid): the approval channel, so contact tools treat them as missing. Composed in bootstrap. Unset: none.
   */
  approvalChannelUids?(): ReadonlySet<string>;
  /**
   * Save an agent's send_message as a draft the owner approves (messaging/drafts, which outbound must not import);
   * composed in bootstrap. Throws OutboundRefusedError with the reason when the draft is refused (limits, content).
   * Unset: such a send is refused.
   */
  saveAgentDraft?(input: AgentDraftRequest): AgentDraftReceipt;
  /**
   * Extra top-level blocks of `get_sync_status` from features the sync domain must not import (the
   * webhook outbox, ADR-0004). Composed in bootstrap; read-only.
   */
  statusSections?(): Record<string, unknown>;
}
