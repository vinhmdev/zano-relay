import type { AgentAppId, McpTransport, ServerEntry } from "./agent_app_model.ts";

export type AgentAppAction = "add" | "update" | "remove" | "restore";

/** What the page asks for: names only, never a command, a path or file content (ADR-0007 §9.4). */
export interface AgentAppChange {
  action: AgentAppAction;
  instance?: string | undefined;
  transport?: McpTransport | undefined;
  backupId?: string | undefined;
}

/** A change worked out and shown to the owner, waiting for Ghi; in memory only, 5 minutes, used once (ADR-0007 §9.3). */
export interface AgentAppPlan {
  id: string;
  appId: AgentAppId;
  action: AgentAppAction;
  /** null for restore */
  instance: string | null;
  entryName: string | null;
  transport: McpTransport | null;
  /** the resolved file (symlinks followed) */
  file: string;
  diff: string;
  /** null when the file does not exist yet */
  sha256: string | null;
  /** the whole new content; null when the app's own CLI writes */
  content: string | null;
  /** the entry before and after; null = not there (restore: both null, the whole file is compared) */
  before: ServerEntry | null;
  after: ServerEntry | null;
  backupPath: string | null;
  /** the CLI calls, each an argument array run without a shell; empty for a file edit */
  cliCalls: string[][];
  /** the new content holds http.token, so the file is written readable by its owner only */
  hasSecret: boolean;
  expiresAt: number;
}

export interface AgentAppBackup {
  id: string;
  path: string;
  createdAt: number;
}

/** One line of agent_connections.log: never a token, never file content. */
export interface ConnectionLogEntry {
  at: string;
  app: AgentAppId;
  file: string;
  action: AgentAppAction;
  instance: string | null;
  transport: McpTransport | null;
  backup_path: string | null;
  sha256_before: string | null;
  sha256_after: string | null;
  is_verified: boolean;
}
