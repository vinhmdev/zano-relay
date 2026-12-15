export const AGENT_APP_IDS = ["claude_code", "claude_desktop", "codex", "cursor", "antigravity", "gemini_cli", "vscode", "windsurf", "orca", "other"] as const;
export type AgentAppId = (typeof AGENT_APP_IDS)[number];
export type McpTransport = "stdio" | "http";
export type EntryStatus = "missing" | "current" | "outdated" | "conflict" | "managed_elsewhere" | "unreadable";
/** How the snippet is built: the app's own CLI (Claude Code, Orca), a TOML table (Codex), or a JSON entry. */
type SnippetStyle = "claude_cli" | "orca_cli" | "codex_toml" | "json";

/** One known agent app: the fixed facts about it (ADR-0007 §9.1) and whether it is on this machine. */
export interface AgentApp {
  appId: AgentAppId;
  name: string;
  /** null: the app keeps its servers somewhere Zano-relay does not read (Orca, unknown apps) */
  file: string | null;
  format: "json" | "jsonc" | "toml" | null;
  /** the key holding the servers in a JSON file */
  key: "mcpServers" | "servers";
  /** who writes when the page adds, updates or removes the entry; snippet_only: copy and paste */
  writeMethod: "app_cli" | "file_edit" | "snippet_only";
  /** what the page can write itself; empty = copy and paste only */
  writableTransports: readonly McpTransport[];
  style: SnippetStyle;
  /** the key an http entry keeps its address under (Antigravity documents `serverUrl`) */
  urlKey: "url" | "serverUrl";
  /** entries say `"type": "stdio" | "http"` (VS Code, Claude Code) */
  hasTypeField: boolean;
  /**
   * Opened from the Dock/Finder, macOS gives an app launchd's short PATH (/usr/bin:/bin:/usr/sbin:/sbin), so `npx` from
   * nvm or Homebrew is not found unless the app loads the login shell's environment itself. true: its JSON entry carries
   * `env.PATH` with the folder of the Node running this page (ADR-0007 §9.2). VS Code resolves the shell environment
   * (FAQ "Resolving shell environment fails"), so it needs none; Claude Desktop (MCP docs: servers inherit only a subset
   * of the environment) and Antigravity (GUI-launch PATH bug, Google AI forum, 2026-04) do; Cursor and Windsurf are not
   * verified, so they keep it.
   */
  needsPathEnv: boolean;
  restartNote: string;
  isInstalled: boolean;
  installUrl: string | null;
}

/** What the machine looks like to this feature; tests hand in their own folders. */
export interface AgentAppDeps {
  home: string;
  env: NodeJS.ProcessEnv;
  /** the Node binary running this page; its folder goes on PATH for apps opened from the Dock */
  nodePath: string;
  /** folders searched for a CLI after $PATH (where installers put them even when the page's PATH misses them) */
  binDirs: string[];
  /** folders holding .app bundles (/Applications, ~/Applications) */
  applicationDirs: string[];
  /** names of the Orca bots this machine can reach (`orca bot list --json`); rejects when Orca cannot answer */
  listOrcaBots: () => Promise<string[]>;
}

/** One server entry as another app's file holds it: any shape, so every field is checked before use. */
export interface ServerEntry {
  command?: unknown;
  args?: unknown;
  url?: unknown;
  serverUrl?: unknown;
  env?: unknown;
  [field: string]: unknown;
}

/** What an instance's entry should be: stdio arguments, HTTP address and token from its own config. */
export interface InstanceTemplate {
  name: string;
  entry: string;
  args: string[];
  httpUrl: string;
  token: string | null;
}

/** One line of the app's card. */
export interface AgentAppEntry {
  instance: string | null;
  entry_name: string;
  transport: McpTransport | null;
  status: EntryStatus;
  detail: string | null;
}

export interface AgentAppSnippet {
  format: "json" | "toml" | "shell";
  text: string;
  /** run_command: a terminal command; paste_into_file: content for `file_path` (or the app's MCP config when null) */
  action: "run_command" | "paste_into_file";
  /** the absolute path of the file to paste into; null for a command, or when Zano-relay does not know the app */
  file_path: string | null;
  /** the key the entry goes under in that file (`mcpServers`, `servers`, `mcp_servers` for TOML); null for a command */
  file_key: string | null;
  /** the server name the snippet uses (`zano-relay` or `zano-relay-<instance>`) */
  entry_name: string;
}

export type AgentAppProblem =
  | "not_found" | "instance_unavailable" | "invalid" | "refused" | "managed_elsewhere" | "entry_conflict" | "unparseable_file"
  | "path_outside_home" | "file_changed" | "plan_expired";

/** A refusal with a reason the owner can act on (Vietnamese, never a token). */
export class AgentAppError extends Error {
  override name = "AgentAppError";
  readonly problem: AgentAppProblem;

  constructor(problem: AgentAppProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}

/** A bot name as Orca shows it: 1–100 characters, no control characters. null = fine. */
function problemOf(name: string): string | null {
  if (name.trim() === "" || name.length > 100) return "Tên bot Orca cần 1–100 ký tự.";
  // a leading "-" would be read as an option of `orca bot tools add`
  if (name.trimStart().startsWith("-")) return "Tên bot Orca không được bắt đầu bằng dấu -.";
  // control characters (U+0000–U+001F, U+007F) would break the command line
  if ([...name].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) return "Tên bot Orca không được chứa ký tự điều khiển.";
  return null;
}

export const OrcaBotName = { problemOf } as const;
