/** An agent app on this machine and the Zano-relay entries in its MCP config (contract schema AgentApp, ADR-0007 §9). */
export type AgentAppId =
  | "claude_code"
  | "claude_desktop"
  | "codex"
  | "cursor"
  | "antigravity"
  | "gemini_cli"
  | "vscode"
  | "windsurf"
  | "orca"
  | "other";

export type AgentAppEntryStatus = "missing" | "current" | "outdated" | "conflict" | "managed_elsewhere" | "unreadable";
export type McpTransport = "stdio" | "http";

export interface AgentAppEntry {
  instance: string | null;
  entry_name?: string;
  transport?: McpTransport | null;
  status: AgentAppEntryStatus;
  detail?: string | null;
}

export interface AgentApp {
  app_id: string;
  name: string;
  /** its program on PATH (or a known bin folder) or its .app bundle */
  is_installed: boolean;
  /** the app's download or setup page */
  install_url?: string | null;
  config_path?: string | null;
  write_method: "app_cli" | "file_edit" | "snippet_only";
  /** what the page can write itself; empty = copy and paste only */
  writable_transports: McpTransport[];
  restart_note?: string;
  problem?: "unparseable_file" | "unknown_format" | null;
  entries: AgentAppEntry[];
}

/** What the owner does with a snippet: run it in a terminal, or paste it into the app's config file. */
export type AgentAppSnippetAction = "run_command" | "paste_into_file";

/** The entry as text to paste by hand, tokens masked (no endpoint returns the full token, ADR-0007 §9). */
export interface AgentAppSnippet {
  format: "json" | "toml" | "shell";
  text_masked: string;
  action: AgentAppSnippetAction;
  /** absolute path of the file to paste into; null for a command, or when the app is unknown */
  file_path: string | null;
  /** the key the entry goes under in that file (mcpServers, servers, mcp_servers); null for a command */
  file_key: string | null;
  /** the server name the snippet uses (`zano-relay` or `zano-relay-<instance>`), from the server */
  entry_name: string;
  /** true: `text_masked` is the whole snippet (stdio: no secret), so the page may copy it */
  is_complete: boolean;
  /** the terminal command that prints the whole snippet (with the token) to stdout */
  full_snippet_command: string;
}

/** The Orca bots a command can name; is_list_available false when Orca did not answer (the page asks for a name). */
export interface OrcaBotList {
  bot_names: string[];
  is_list_available: boolean;
}

/** A change to ask for: names only; the server builds everything that is written (ADR-0007 §9.4). */
export type AgentAppChange =
  | { action: "add" | "update"; instance: string; transport: McpTransport }
  | { action: "remove"; instance: string }
  | { action: "restore"; backup_id: string };

/** A change worked out but not written yet: shown to the owner, good for 5 minutes and one apply. */
export interface AgentAppPlan {
  plan_id: string;
  action: "add" | "update" | "remove" | "restore";
  instance: string | null;
  entry_name: string | null;
  file_path: string;
  /** unified diff, tokens and other servers' values hidden */
  diff: string;
  backup_path: string | null;
  cli_command: string | null;
  restart_note: string;
}

export interface AgentAppChangeResult {
  restart_note: string;
  app: AgentApp;
}

export interface AgentAppBackup {
  backup_id: string;
  path: string;
  created_at: number;
}

/** What the connections screen needs from the server; AgentAppApiAdapter implements it, tests hand in a fake. */
export interface AgentAppApi {
  listAgentApps(): Promise<AgentApp[]>;
  /** `bot`: Orca only, required there */
  getSnippet(appId: AgentAppId, instance: string, transport: McpTransport, bot?: string): Promise<AgentAppSnippet>;
  listOrcaBots(): Promise<OrcaBotList>;
  planChange(appId: string, change: AgentAppChange): Promise<AgentAppPlan>;
  applyPlan(appId: string, planId: string): Promise<AgentAppChangeResult>;
  listBackups(appId: string): Promise<AgentAppBackup[]>;
}

export const AGENT_APP_IDS: readonly AgentAppId[] = [
  "claude_code",
  "claude_desktop",
  "codex",
  "cursor",
  "antigravity",
  "gemini_cli",
  "vscode",
  "windsurf",
  "orca",
  "other",
];
