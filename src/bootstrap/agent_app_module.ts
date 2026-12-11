/**
 * "Kết nối MCP", read-only (ADR-0007 §9, phase A): which agent apps are on this machine, whether each already has a
 * Zano-relay entry per instance, and the entry as text to paste by hand. Machine-level like `instance_module.ts`: it
 * reads other apps' config files (fixed paths under $HOME, never a path from a request) and every instance's config,
 * and composes no feature. Nothing here writes a file; plan / diff / apply and restore are phase B.
 *
 * The full http.token never leaves through HTTP (ADR-0007 §9): the page gets the snippet masked, and the terminal
 * command `npx github:vinhmdev/zano-relay agent-app snippet <app>` (registered here) prints it whole to stdout, for the owner only.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { InvalidArgumentError, type Command } from "commander";
import type { CliDeps } from "../shared/cli/cli_context_adapter.ts";
import { AppConfig, ConfigError, HTTP_HOST } from "../shared/config/app_config.ts";
import { DEFAULT_INSTANCE } from "../shared/config/instance_config.ts";
import { InstanceRegistryAdapter } from "../shared/config/instance_registry_adapter.ts";
import { NPX_COMMAND, NPX_PACKAGE } from "../shared/config/product_name_config.ts";
import { UiHttpError } from "../shared/ui/ui_response_service.ts";

export const AGENT_APP_IDS = ["claude_code", "claude_desktop", "codex", "cursor", "antigravity", "gemini_cli", "vscode", "windsurf", "orca", "other"] as const;
export type AgentAppId = (typeof AGENT_APP_IDS)[number];
export type McpTransport = "stdio" | "http";
type EntryStatus = "missing" | "current" | "outdated" | "conflict" | "managed_elsewhere" | "unreadable";
/** What the owner does with a snippet: run it in a terminal, or paste it into the app's config file. */
type SnippetAction = "run_command" | "paste_into_file";
/** How the snippet is built: the app's own CLI (Claude Code, Orca), a TOML table (Codex), or a JSON entry. */
type SnippetStyle = "claude_cli" | "orca_cli" | "codex_toml" | "json";

interface AppSpec {
  appId: AgentAppId;
  name: string;
  /** null: the app keeps its servers somewhere Zano-relay does not read (Orca, unknown apps) */
  file: string | null;
  format: "json" | "jsonc" | "toml" | null;
  /** the key holding the servers in a JSON file */
  key: "mcpServers" | "servers";
  writeMethod: "app_cli" | "file_edit" | "snippet_only";
  style: SnippetStyle;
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

/** An executable regular file (a symlink to one counts). */
function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

type Locator = Pick<AgentAppDeps, "env" | "binDirs" | "applicationDirs">;

/** A program on $PATH or in a known bin folder (no shell, no `which`); its path, or null. */
function findProgram(program: string, d: Locator, extraDirs: string[] = []): string | null {
  const dirs = [...(d.env.PATH ?? "").split(path.delimiter), ...d.binDirs, ...extraDirs].filter((dir) => dir !== "");
  for (const dir of dirs) {
    const candidate = path.join(dir, program);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

const hasAppBundle = (bundle: string, d: Locator): boolean => d.applicationDirs.some((dir) => fs.existsSync(path.join(dir, bundle)));

/** The Orca CLI: on PATH, or inside Orca.app. */
function findOrcaCli(d: Locator): string | null {
  return findProgram("orca", d) ?? d.applicationDirs.map((dir) => path.join(dir, "Orca.app", "Contents", "Resources", "bin", "orca")).find(isExecutable) ?? null;
}

/**
 * The file Antigravity reads. agy 1.5.x keeps its global MCP config in ~/.gemini/config/mcp_config.json; older installs
 * used ~/.gemini/antigravity/mcp_config.json, which newer ones leave as a symlink to the new file (QA f374c9d). So: the
 * new file when it exists; else the old one, resolved when it is a symlink; else the new one (where agy would create it).
 */
function antigravityFile(home: string): string {
  const current = path.join(home, ".gemini", "config", "mcp_config.json");
  if (fs.existsSync(current)) return current;
  const legacy = path.join(home, ".gemini", "antigravity", "mcp_config.json");
  try {
    return fs.lstatSync(legacy).isSymbolicLink() ? fs.realpathSync(legacy) : legacy;
  } catch {
    return current;
  }
}

/**
 * Fixed targets (ADR-0007 §9.1); paths and keys from each app's docs as of 2026-12. Installed = its program on PATH (or a
 * known bin folder) or its .app bundle; a leftover config folder alone does not count.
 */
function appSpecs(d: AgentAppDeps): AppSpec[] {
  const h = d.home;
  const lib = path.join(h, "Library", "Application Support");
  const claudeDir = d.env.CLAUDE_CONFIG_DIR;
  const claudeFile = claudeDir ? path.join(claudeDir, ".claude.json") : path.join(h, ".claude.json");
  const codexHome = d.env.CODEX_HOME || path.join(h, ".codex");
  const has = (program: string, extraDirs: string[] = []): boolean => findProgram(program, d, extraDirs) !== null;
  return [
    {
      appId: "claude_code", name: "Claude Code", file: claudeFile, format: "json", key: "mcpServers", writeMethod: "app_cli", style: "claude_cli", needsPathEnv: false,
      restartNote: "Phiên mới thấy ngay; phiên đang mở: gõ /mcp để kết nối lại.", isInstalled: has("claude", [path.join(h, ".claude", "local")]),
      installUrl: "https://code.claude.com/docs/en/setup",
    },
    {
      appId: "claude_desktop", name: "Claude Desktop", file: path.join(lib, "Claude", "claude_desktop_config.json"), format: "json", key: "mcpServers",
      writeMethod: "file_edit", style: "json", needsPathEnv: true, restartNote: "Thoát hẳn Claude Desktop (⌘Q) rồi mở lại.", isInstalled: hasAppBundle("Claude.app", d),
      installUrl: "https://claude.com/download",
    },
    {
      appId: "codex", name: "Codex CLI", file: path.join(codexHome, "config.toml"), format: "toml", key: "mcpServers", style: "codex_toml", needsPathEnv: false,
      writeMethod: has("codex") ? "app_cli" : "snippet_only", restartNote: "Phiên Codex mới thấy ngay.", isInstalled: has("codex") || hasAppBundle("Codex.app", d),
      installUrl: "https://developers.openai.com/codex/cli",
    },
    {
      appId: "cursor", name: "Cursor", file: path.join(h, ".cursor", "mcp.json"), format: "json", key: "mcpServers", writeMethod: "file_edit", style: "json", needsPathEnv: true,
      restartNote: "Bật server trong Cursor Settings → MCP, hoặc tải lại cửa sổ.", isInstalled: hasAppBundle("Cursor.app", d) || has("cursor"),
      installUrl: "https://cursor.com/download",
    },
    {
      appId: "antigravity", name: "Antigravity", file: antigravityFile(h), format: "json", key: "mcpServers",
      writeMethod: "file_edit", style: "json", needsPathEnv: true, restartNote: "Mở phiên Antigravity mới, hoặc làm mới trong bảng MCP của ứng dụng.",
      isInstalled: hasAppBundle("Antigravity.app", d) || has("agy") || has("antigravity"), installUrl: "https://antigravity.google/download",
    },
    {
      appId: "gemini_cli", name: "Gemini CLI", file: path.join(h, ".gemini", "settings.json"), format: "json", key: "mcpServers", style: "json", needsPathEnv: false,
      writeMethod: has("gemini") ? "app_cli" : "file_edit", restartNote: "Phiên Gemini mới thấy ngay.", isInstalled: has("gemini"),
      installUrl: "https://github.com/google-gemini/gemini-cli",
    },
    {
      appId: "vscode", name: "VS Code (Copilot agent)", file: path.join(lib, "Code", "User", "mcp.json"), format: "jsonc", key: "servers", writeMethod: "file_edit",
      style: "json", needsPathEnv: false, restartNote: "Chạy lệnh Developer: Reload Window.", isInstalled: hasAppBundle("Visual Studio Code.app", d) || has("code"),
      installUrl: "https://code.visualstudio.com/download",
    },
    {
      appId: "windsurf", name: "Windsurf", file: path.join(h, ".codeium", "windsurf", "mcp_config.json"), format: "json", key: "mcpServers", writeMethod: "file_edit",
      style: "json", needsPathEnv: true, restartNote: "Làm mới trong bảng MCP của Windsurf.", isInstalled: hasAppBundle("Windsurf.app", d) || has("windsurf"),
      installUrl: "https://windsurf.com/download",
    },
    {
      appId: "orca", name: "Orca", file: null, format: null, key: "mcpServers", writeMethod: "snippet_only", style: "orca_cli", needsPathEnv: false,
      restartNote: "Bot nhận công cụ ngay, không cần mở lại.", isInstalled: findOrcaCli(d) !== null, installUrl: "https://github.com/stablyai/orca",
    },
    {
      appId: "other", name: "Ứng dụng khác", file: null, format: null, key: "mcpServers", writeMethod: "snippet_only", style: "json", needsPathEnv: false,
      restartNote: "Mở lại ứng dụng nếu nó không tự nhận.", isInstalled: true, installUrl: null,
    },
  ];
}

/** `zano-relay` for the default instance, `zano-relay-<name>` for a named one (ADR-0007 §9.2). */
const entryName = (instance: string): string => (instance === DEFAULT_INSTANCE ? "zano-relay" : `zano-relay-${instance}`);
/** Names Zano-relay would use; an Orca-written copy carries `-orca-<id>`. */
const OUR_NAME = /^zano-relay(-[a-z0-9-]+)?$/;
const ORCA_MANAGED = /-orca-[0-9a-z]+$/;

/**
 * The arguments after `npx` that start the MCP server over stdio: `-y github:vinhmdev/zano-relay --instance <name> mcp`.
 * `--instance` is always there, `default` included: without it `mcp` falls back to $ZANO_RELAY_INSTANCE
 * (InstanceConfig.chooseInstanceName), so an app started from a shell that sets it would open another Zalo account.
 */
function launcherArgs(instance: string): string[] {
  return ["-y", NPX_PACKAGE, "--instance", instance, "mcp"];
}

/** JSON with // and /* *\/ comments and trailing commas (VS Code mcp.json), read-only. */
function parseJsonc(text: string): unknown {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === "\"") inString = false;
    } else if (c === "\"") {
      inString = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

interface InstanceTemplate {
  name: string;
  entry: string;
  args: string[];
  httpUrl: string;
  token: string | null;
}

/** Every known instance with the entry it should have (stdio args, HTTP url and token from its own config). */
function templates(d: AgentAppDeps): InstanceTemplate[] {
  return InstanceRegistryAdapter.knownInstanceNames(d.home).map((name) => {
    const config = InstanceRegistryAdapter.loadInstance(name, d.home).config;
    const port = config?.http.port ?? 0;
    return {
      name, entry: entryName(name), args: launcherArgs(name),
      httpUrl: `http://${HTTP_HOST}:${port}/mcp`, token: config?.http.token ?? null,
    };
  });
}

type ServerEntry = { command?: unknown; args?: unknown; url?: unknown; serverUrl?: unknown; env?: unknown };

const argsOf = (e: ServerEntry): string[] => (Array.isArray(e.args) ? e.args.map(String) : []);
const commandOf = (e: ServerEntry): string => (typeof e.command === "string" ? e.command : "");
const urlOf = (e: ServerEntry): string | null => (typeof e.url === "string" ? e.url : typeof e.serverUrl === "string" ? e.serverUrl : null);
const CLI_JS = /(^|\/)dist\/cli\.js$/;
const isOurPackage = (arg: string): boolean => arg === NPX_PACKAGE || arg.startsWith(`${NPX_PACKAGE}#`);

/** Ours = it runs Zano-relay's `mcp` (npx package, a global `zano-relay`, or a cli.js path), or calls a local /mcp URL. */
function isOurs(e: ServerEntry): boolean {
  const args = argsOf(e);
  const runsOurCli = args.some((a) => CLI_JS.test(a) || isOurPackage(a)) || path.basename(commandOf(e)) === "zano-relay";
  if (runsOurCli && args.includes("mcp")) return true;
  return /^http:\/\/(127\.0\.0\.1|localhost):\d+\/mcp$/.test(urlOf(e) ?? "");
}

/** The instance an stdio entry names with `--instance <name>`; null without the flag. */
function instanceOfArgs(args: string[]): string | null {
  const at = args.indexOf("--instance");
  return at >= 0 ? (args[at + 1] ?? "") : null;
}

/** The arguments with a pinned package (`github:vinhmdev/zano-relay#<ref>`) read as the plain one, so a pin is not a difference. */
const unpinnedArgs = (args: string[]): string[] => args.map((a) => (isOurPackage(a) ? NPX_PACKAGE : a));

/**
 * `mcp --read-only` (only read tools) is the owner's choice, not a difference: one trailing `--read-only` is accepted,
 * reported in the detail, and kept in the snippet offered for that entry.
 */
const READ_ONLY_ARG = "--read-only";
const READ_ONLY_DETAIL = "Chỉ đọc (mcp --read-only): agent chỉ có công cụ đọc, không đồng bộ, không tải tệp, không gửi tin.";
const isReadOnlyArgs = (args: string[]): boolean => args.at(-1) === READ_ONLY_ARG;
const withoutReadOnly = (args: string[]): string[] => (isReadOnlyArgs(args) ? args.slice(0, -1) : args);

/** `env.PATH` of an entry has a folder holding an executable npx. */
function hasNpxOnEnvPath(e: ServerEntry): boolean {
  const env = e.env && typeof e.env === "object" ? (e.env as Record<string, unknown>) : {};
  const pathValue = typeof env.PATH === "string" ? env.PATH : "";
  return pathValue.split(path.delimiter).some((dir) => dir !== "" && isExecutable(path.join(dir, "npx")));
}

/**
 * A same-named entry that is not Zano-relay blocks ours (`claude mcp add` refuses the name, a pasted entry would
 * overwrite it); Zano-relay never removes it, so the card says what the owner can do.
 */
const conflictDetail = (spec: AppSpec): string =>
  `Trùng tên với một server khác: đổi tên hoặc xoá mục đó trong ${spec.name} rồi ${spec.style === "claude_cli" || spec.style === "orca_cli" ? "chạy lại lệnh" : "dán lại đoạn bên dưới"}.`;

/**
 * Compare one entry with the instance's template. `spec.needsPathEnv`: the app does not load the shell's PATH, so an
 * npx entry also needs an env.PATH with npx in it (ADR-0007 §9.2).
 */
function statusOfEntry(e: ServerEntry, t: InstanceTemplate, spec: AppSpec): { status: EntryStatus; transport: McpTransport | null; detail: string | null } {
  const needsPathEnv = spec.needsPathEnv;
  const url = urlOf(e);
  if (!isOurs(e)) return { status: "conflict", transport: url ? "http" : "stdio", detail: conflictDetail(spec) };
  if (url) return url === t.httpUrl ? { status: "current", transport: "http", detail: null } : { status: "outdated", transport: "http", detail: `URL khác ${t.httpUrl}` };
  const args = argsOf(e);
  const command = commandOf(e);
  const current = { status: "current" as const, transport: "stdio" as const, detail: isReadOnlyArgs(args) ? READ_ONLY_DETAIL : null };
  const opened = instanceOfArgs(args);
  if (opened === null) return { status: "outdated", transport: "stdio", detail: `Thiếu --instance ${t.name}: biến ZANO_RELAY_INSTANCE trong shell có thể mở tài khoản khác.` };
  if (opened !== t.name) return { status: "outdated", transport: "stdio", detail: `Mở instance khác (${opened || "trống"})` };
  const cliJs = args.find((a) => CLI_JS.test(a));
  if (cliJs !== undefined) {
    // the older form: absolute Node + cli.js paths; fine while both exist and the cli.js is not in npx's cache
    if (!fs.existsSync(command)) return { status: "outdated", transport: "stdio", detail: `Đường dẫn Node không còn (${command})` };
    if (!fs.existsSync(cliJs)) return { status: "outdated", transport: "stdio", detail: `Không còn file ${cliJs}` };
    if (cliJs.includes(`${path.sep}_npx${path.sep}`)) return { status: "outdated", transport: "stdio", detail: "Trỏ vào bộ nhớ đệm của npx, sẽ hỏng khi npx tải lại; thay bằng lệnh mới." };
    return current;
  }
  if (path.basename(command) === "npx") {
    if (JSON.stringify(unpinnedArgs(withoutReadOnly(args))) !== JSON.stringify(t.args)) return { status: "outdated", transport: "stdio", detail: `Tham số khác: ${args.join(" ")}` };
    if (needsPathEnv && !hasNpxOnEnvPath(e)) {
      return { status: "outdated", transport: "stdio", detail: "Thiếu env.PATH có npx: mở từ Dock, ứng dụng không tìm thấy npx. Dán lại đoạn mới." };
    }
  }
  return current;
}

interface AgentAppEntry { instance: string | null; entry_name: string; transport: McpTransport | null; status: EntryStatus; detail: string | null }

const tilde = (p: string | null, home: string): string | null => (p && p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p);

/** The server entries under the app's key (JSON or JSONC); throws when the file is not in that shape. */
function parseServers(spec: AppSpec, text: string): Record<string, ServerEntry> {
  const doc = (spec.format === "jsonc" ? parseJsonc(text) : JSON.parse(text)) as Record<string, unknown> | null;
  const raw = doc && typeof doc === "object" ? doc[spec.key] : undefined;
  if (raw !== undefined && (typeof raw !== "object" || raw === null || Array.isArray(raw))) throw new Error("unknown format");
  return (raw ?? {}) as Record<string, ServerEntry>;
}

/**
 * The app's stdio entry for this instance is ours and ends with `--read-only` (read-only; an unreadable file is no).
 * Codex's TOML is skipped on purpose: phase A never parses TOML content (only table names, see the status check), so
 * a Codex snippet is always offered without `--read-only`; the owner adds it by hand if wanted.
 */
function hasReadOnlyEntry(spec: AppSpec, t: InstanceTemplate): boolean {
  if (!spec.file || spec.format === null || spec.format === "toml") return false;
  try {
    const e = parseServers(spec, fs.readFileSync(spec.file, "utf8"))[t.entry];
    return !!e && typeof e === "object" && isOurs(e) && urlOf(e) === null && isReadOnlyArgs(argsOf(e));
  } catch {
    return false;
  }
}

/** Read one app's file and compare every instance's entry with the template. */
function describeApp(spec: AppSpec, tpl: InstanceTemplate[], d: AgentAppDeps): Record<string, unknown> {
  const base = {
    app_id: spec.appId, name: spec.name, is_installed: spec.isInstalled, install_url: spec.installUrl, config_path: tilde(spec.file, d.home),
    write_method: spec.writeMethod, restart_note: spec.restartNote,
  };
  const missing = (): AgentAppEntry[] => tpl.map((t) => ({ instance: t.name, entry_name: t.entry, transport: null, status: "missing", detail: null }));
  if (!spec.file || !fs.existsSync(spec.file)) return { ...base, problem: null, entries: spec.file ? missing() : [] };
  let text: string;
  try {
    text = fs.readFileSync(spec.file, "utf8");
  } catch {
    return { ...base, problem: "unparseable_file", entries: tpl.map((t) => ({ instance: t.name, entry_name: t.entry, transport: null, status: "unreadable", detail: "Không đọc được file" })) };
  }
  if (spec.format === "toml") {
    // read-only check of table names; the TOML content is not parsed (phase A)
    return {
      ...base, problem: null, entries: tpl.map((t) => {
        const found = new RegExp(`^\\[mcp_servers\\.("?)${t.entry.replace(/-/g, "\\-")}\\1\\]`, "m").test(text);
        return { instance: t.name, entry_name: t.entry, transport: null, status: found ? "unreadable" : "missing", detail: found ? "Có mục này; nội dung TOML không được đọc chi tiết" : null };
      }),
    };
  }
  let servers: Record<string, ServerEntry>;
  try {
    servers = parseServers(spec, text);
  } catch {
    return { ...base, problem: "unparseable_file", entries: tpl.map((t) => ({ instance: t.name, entry_name: t.entry, transport: null, status: "unreadable", detail: "File không đọc được dưới dạng JSON" })) };
  }
  const entries: AgentAppEntry[] = tpl.map((t) => {
    const e = servers[t.entry];
    if (!e || typeof e !== "object") return { instance: t.name, entry_name: t.entry, transport: null, status: "missing", detail: null };
    return { instance: t.name, entry_name: t.entry, ...statusOfEntry(e, t, spec) };
  });
  const expected = new Set(tpl.map((t) => t.entry));
  for (const [name, e] of Object.entries(servers)) {
    if (expected.has(name) || !OUR_NAME.test(name.replace(ORCA_MANAGED, ""))) continue;
    if (ORCA_MANAGED.test(name)) entries.push({ instance: null, entry_name: name, transport: null, status: "managed_elsewhere", detail: "Do Orca quản lý; Zano-relay không sửa." });
    else entries.push({ instance: null, entry_name: name, transport: null, status: isOurs(e) ? "outdated" : "conflict", detail: "Tên không ứng với instance nào đang có." });
  }
  return { ...base, problem: null, entries };
}

/** GET /agent-apps: every known app (not "other") with its entries per instance. Never returns a token. */
function listApps(d: AgentAppDeps = defaultDeps()): Array<Record<string, unknown>> {
  const tpl = templates(d);
  return appSpecs(d).filter((s) => s.appId !== "other").map((s) => describeApp(s, tpl, d));
}

/** Bot names from `orca bot list --json` (`{ result: { bots: [{ name }] } }`); anything else is no names. */
function parseOrcaBotList(stdout: string): string[] {
  let doc: unknown;
  try {
    doc = JSON.parse(stdout);
  } catch {
    return [];
  }
  const bots = (doc as { result?: { bots?: unknown } } | null)?.result?.bots;
  if (!Array.isArray(bots)) return [];
  const names = bots.map((b) => (b && typeof b === "object" ? (b as { name?: unknown }).name : undefined)).filter((n): n is string => typeof n === "string" && botNameProblem(n) === null);
  return [...new Set(names)];
}

/** `orca bot list --json`, no shell, 3 s at most. */
function listOrcaBotsWithCli(d: Locator): Promise<string[]> {
  const orca = findOrcaCli(d);
  if (orca === null) return Promise.reject(new Error("Orca CLI not found"));
  return new Promise((resolve, reject) => {
    execFile(orca, ["bot", "list", "--json"], { timeout: 3_000, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(new Error(`orca bot list: ${err.message}`));
      else resolve(parseOrcaBotList(stdout));
    });
  });
}

function defaultDeps(): AgentAppDeps {
  const home = os.homedir();
  const locator: Locator = {
    env: process.env,
    binDirs: [path.join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"],
    applicationDirs: ["/Applications", path.join(home, "Applications")],
  };
  return { home, nodePath: process.execPath, ...locator, listOrcaBots: () => listOrcaBotsWithCli(locator) };
}

/** GET /agent-apps/orca/bots: the bots a command can name; an empty list with is_list_available false when Orca does not answer. */
async function listOrcaBots(d: AgentAppDeps = defaultDeps()): Promise<{ bot_names: string[]; is_list_available: boolean }> {
  try {
    return { bot_names: await d.listOrcaBots(), is_list_available: true };
  } catch {
    return { bot_names: [], is_list_available: false };
  }
}

/** A bot name as Orca shows it: 1–100 characters, no control characters. null = fine. */
function botNameProblem(name: string): string | null {
  if (name.trim() === "" || name.length > 100) return "Tên bot Orca cần 1–100 ký tự.";
  // a leading "-" would be read as an option of `orca bot tools add`
  if (name.trimStart().startsWith("-")) return "Tên bot Orca không được bắt đầu bằng dấu -.";
  // control characters (U+0000–U+001F, U+007F) would break the command line
  if ([...name].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) return "Tên bot Orca không được chứa ký tự điều khiển.";
  return null;
}

/** `zr_…9f2c`: the first three and last four characters of a token. */
const maskToken = (token: string): string => `${token.slice(0, 3)}…${token.slice(-4)}`;
/** One shell word: as is when safe, else in single quotes. */
const shellWord = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);

/** JSON indented by two, with arrays of plain values and one-key objects kept on one line (`"args": ["-y", "…", "mcp"]`). */
function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2)
    .replace(/\{\n\s+("(?:[^"\\]|\\.)*": "(?:[^"\\]|\\.)*")\n\s*\}/g, "{ $1 }")
    .replace(/\[\n\s+((?:"(?:[^"\\]|\\.)*"|[\w.-]+)(?:,\n\s+(?:"(?:[^"\\]|\\.)*"|[\w.-]+))*)\n\s*\]/g, (_m, items: string) => `[${items.split(/,\n\s+/).join(", ")}]`);
}

interface AgentAppSnippet {
  format: "json" | "toml" | "shell";
  text: string;
  /** run_command: a terminal command; paste_into_file: content for `file_path` (or the app's MCP config when null) */
  action: SnippetAction;
  /** the absolute path of the file to paste into; null for a command, or when Zano-relay does not know the app */
  file_path: string | null;
  /** the key the entry goes under in that file (`mcpServers`, `servers`, `mcp_servers` for TOML); null for a command */
  file_key: string | null;
  /** the server name the snippet uses (`zano-relay` or `zano-relay-<instance>`, see entryName) */
  entry_name: string;
}

/**
 * The entry as text to paste by hand. `reveal: false` (the page, GET …/snippet) masks the token; `reveal: true` is for
 * the terminal command only (`agent-app snippet`), never for an HTTP answer (ADR-0007 §9). Only the fixed template:
 * `npx -y github:vinhmdev/zano-relay [--instance <name>] mcp`, stdio or http, and for Orca the bot the owner picked; a trailing
 * `--read-only` is kept when the app's existing entry has it.
 */
function snippet(appId: string, instance: string, transport: McpTransport, opts: { reveal: boolean; bot?: string }, d: AgentAppDeps = defaultDeps()): AgentAppSnippet {
  const spec = appSpecs(d).find((s) => s.appId === appId);
  if (!spec) throw new UiHttpError(404, "not_found", `Không biết ứng dụng ${appId}`);
  const t = templates(d).find((x) => x.name === instance);
  if (!t) throw new UiHttpError(404, "instance_unavailable", `Không có instance "${instance}"`);
  // re-read through the same resolver as the CLI so a broken config is reported, not guessed
  AppConfig.resolveInstance({ instance });
  let token = "";
  if (transport === "http") {
    if (spec.style === "codex_toml" || spec.style === "orca_cli") throw new UiHttpError(422, "invalid_request", `${spec.name}: chỉ có mẫu stdio (khuyên dùng; không cần token).`);
    if (!t.token) throw new UiHttpError(409, "refused", `Instance "${instance}" chưa có http.token trong config.yaml; HTTP MCP chưa dùng được. Dùng stdio.`);
    token = opts.reveal ? t.token : maskToken(t.token);
  }
  const command = (): AgentAppSnippet => ({ format: "shell", text: "", action: "run_command", file_path: null, file_key: null, entry_name: t.entry });
  // an entry the owner made read-only stays read-only when the snippet is pasted or run again
  const args = transport === "stdio" && hasReadOnlyEntry(spec, t) ? [...t.args, READ_ONLY_ARG] : t.args;
  switch (spec.style) {
    case "claude_cli": {
      const add = transport === "stdio"
        ? `claude mcp add --scope user ${t.entry} -- npx ${args.map(shellWord).join(" ")}`
        : `claude mcp add --scope user --transport http ${t.entry} ${t.httpUrl} --header ${shellWord(`Authorization: Bearer ${token}`)}`;
      // `claude mcp add` refuses a name that exists: replace our own entry; a same-named foreign one (conflict) is never removed
      const status = (describeApp(spec, [t], d).entries as AgentAppEntry[])[0]?.status ?? "missing";
      const isReplace = status !== "missing" && status !== "conflict";
      return { ...command(), text: isReplace ? `claude mcp remove --scope user ${t.entry} && ${add}` : add };
    }
    case "orca_cli": {
      const bot = opts.bot?.trim() ?? "";
      if (bot === "") throw new UiHttpError(422, "invalid_request", "Chọn bot Orca sẽ nhận công cụ.");
      const problem = botNameProblem(bot);
      if (problem !== null) throw new UiHttpError(422, "invalid_request", problem);
      return { ...command(), text: `orca bot tools add ${shellWord(["npx", ...t.args].join(" "))} --name ${t.entry} --bot ${shellWord(bot)}` };
    }
    case "codex_toml":
      return {
        format: "toml", action: "paste_into_file", file_path: spec.file, file_key: "mcp_servers", entry_name: t.entry,
        text: `[mcp_servers.${t.entry}]\ncommand = "npx"\nargs = [${t.args.map((a) => JSON.stringify(a)).join(", ")}]\n`,
      };
    case "json": {
      const stdio = { command: "npx", args, ...(spec.needsPathEnv ? { env: { PATH: `${path.dirname(d.nodePath)}:/usr/bin:/bin` } } : {}) };
      const http = { url: t.httpUrl, headers: { Authorization: `Bearer ${token}` } };
      const entry = spec.appId === "vscode" ? { type: transport, ...(transport === "stdio" ? stdio : http) } : transport === "stdio" ? stdio : http;
      return { format: "json", action: "paste_into_file", file_path: spec.file, file_key: spec.key, entry_name: t.entry, text: formatJson({ [spec.key]: { [t.entry]: entry } }) };
    }
  }
}

/** The terminal command that prints a snippet whole (the page shows it next to a masked snippet), in the npx form the README uses. */
function snippetCommand(appId: string, instance: string, transport: McpTransport): string {
  return `${NPX_COMMAND} agent-app snippet ${appId}${instance === DEFAULT_INSTANCE ? "" : ` --instance ${instance}`}${transport === "http" ? " --transport http" : ""}`;
}

function parseTransport(v: string): McpTransport {
  if (v !== "stdio" && v !== "http") throw new InvalidArgumentError("stdio hoặc http");
  return v;
}

/** `agent-app snippet <app>`: the full snippet on stdout, token included (the page shows it masked). */
function register(program: Command, cli: CliDeps): void {
  const agentApp = program.command("agent-app").description("Ứng dụng agent (Kết nối MCP, ADR-0007 §9)");
  agentApp.command("snippet")
    .description("In đoạn cấu hình MCP đầy đủ (kể cả http.token khi --transport http) ra màn hình, để dán vào ứng dụng agent; trang cấu hình chỉ hiện bản che token")
    .argument("<app>", `ứng dụng: ${AGENT_APP_IDS.join(", ")}`)
    .option("--transport <kind>", "stdio (mặc định, không cần token) hoặc http", parseTransport, "stdio" as McpTransport)
    .option("--bot <name>", "orca: tên bot nhận công cụ (xem orca bot list)")
    .action((app: string, opts: { transport: McpTransport; bot?: string }, cmd: Command) => {
      const instance = AppConfig.resolveInstance({ instance: cmd.optsWithGlobals<{ instance?: string }>().instance }).name;
      if (!(AGENT_APP_IDS as readonly string[]).includes(app)) throw new ConfigError(`Không biết ứng dụng "${app}". Chọn một trong: ${AGENT_APP_IDS.join(", ")}.`);
      let s: AgentAppSnippet;
      try {
        s = snippet(app, instance, opts.transport, { reveal: true, ...(opts.bot !== undefined ? { bot: opts.bot } : {}) });
      } catch (err) {
        if (err instanceof UiHttpError) throw new ConfigError(app === "orca" && opts.bot === undefined ? `${err.message} Thêm --bot và tên bot (danh sách: orca bot list).` : err.message);
        throw err;
      }
      cli.out(s.text);
    });
}

export const AgentAppModule = { listApps, listOrcaBots, snippet, snippetCommand, register, defaultDeps, parseOrcaBotList } as const;
