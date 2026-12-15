import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OrcaBotName, type AgentApp, type AgentAppDeps } from "../models/agent_app_model.ts";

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

/** The Claude Code CLI: on PATH, in a known bin folder, or where its own installer puts it. */
const findClaudeCli = (d: Locator & Pick<AgentAppDeps, "home">): string | null => findProgram("claude", d, [path.join(d.home, ".claude", "local")]);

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
 *
 * `writableTransports` lists only writers checked while building (2026-12-15): `claude mcp add-json` / `remove` run with
 * claude 2.1.347 (stdio only: an http entry would put the token in a process list); the Antigravity file as `agy mcp`
 * writes and lists it; the VS Code file as `code --add-mcp` writes it; the Cursor and Claude Desktop files as their docs
 * give them (Claude Desktop's file takes no http entry). Codex and Gemini CLI were not installed, so their flags are
 * unchecked, and Windsurf's docs name two different files: copy and paste only.
 */
function knownApps(d: AgentAppDeps): AgentApp[] {
  const h = d.home;
  const lib = path.join(h, "Library", "Application Support");
  const claudeDir = d.env.CLAUDE_CONFIG_DIR;
  const claudeFile = claudeDir ? path.join(claudeDir, ".claude.json") : path.join(h, ".claude.json");
  const codexHome = d.env.CODEX_HOME || path.join(h, ".codex");
  const has = (program: string, extraDirs: string[] = []): boolean => findProgram(program, d, extraDirs) !== null;
  const claude = findClaudeCli(d);
  return [
    {
      appId: "claude_code", name: "Claude Code", file: claudeFile, format: "json", key: "mcpServers", writeMethod: "app_cli", writableTransports: claude === null ? [] : ["stdio"], urlKey: "url", hasTypeField: true, style: "claude_cli", needsPathEnv: false,
      restartNote: "Phiên mới thấy ngay; phiên đang mở: gõ /mcp để kết nối lại.", isInstalled: claude !== null,
      installUrl: "https://code.claude.com/docs/en/setup",
    },
    {
      appId: "claude_desktop", name: "Claude Desktop", file: path.join(lib, "Claude", "claude_desktop_config.json"), format: "json", key: "mcpServers",
      writeMethod: "file_edit", writableTransports: ["stdio"], urlKey: "url", hasTypeField: false, style: "json", needsPathEnv: true, restartNote: "Thoát hẳn Claude Desktop (⌘Q) rồi mở lại.", isInstalled: hasAppBundle("Claude.app", d),
      installUrl: "https://claude.com/download",
    },
    {
      appId: "codex", name: "Codex CLI", file: path.join(codexHome, "config.toml"), format: "toml", key: "mcpServers", style: "codex_toml", needsPathEnv: false,
      writeMethod: "snippet_only", writableTransports: [], urlKey: "url", hasTypeField: false, restartNote: "Phiên Codex mới thấy ngay.", isInstalled: has("codex") || hasAppBundle("Codex.app", d),
      installUrl: "https://developers.openai.com/codex/cli",
    },
    {
      appId: "cursor", name: "Cursor", file: path.join(h, ".cursor", "mcp.json"), format: "json", key: "mcpServers", writeMethod: "file_edit", writableTransports: ["stdio", "http"], urlKey: "url", hasTypeField: false, style: "json", needsPathEnv: true,
      restartNote: "Bật server trong Cursor Settings → MCP, hoặc tải lại cửa sổ.", isInstalled: hasAppBundle("Cursor.app", d) || has("cursor"),
      installUrl: "https://cursor.com/download",
    },
    {
      appId: "antigravity", name: "Antigravity", file: antigravityFile(h), format: "json", key: "mcpServers",
      writeMethod: "file_edit", writableTransports: ["stdio", "http"], urlKey: "serverUrl", hasTypeField: false, style: "json", needsPathEnv: true, restartNote: "Mở phiên Antigravity mới, hoặc làm mới trong bảng MCP của ứng dụng.",
      isInstalled: hasAppBundle("Antigravity.app", d) || has("agy") || has("antigravity"), installUrl: "https://antigravity.google/download",
    },
    {
      appId: "gemini_cli", name: "Gemini CLI", file: path.join(h, ".gemini", "settings.json"), format: "json", key: "mcpServers", style: "json", needsPathEnv: false,
      writeMethod: "snippet_only", writableTransports: [], urlKey: "url", hasTypeField: false, restartNote: "Phiên Gemini mới thấy ngay.", isInstalled: has("gemini"),
      installUrl: "https://github.com/google-gemini/gemini-cli",
    },
    {
      appId: "vscode", name: "VS Code (Copilot agent)", file: path.join(lib, "Code", "User", "mcp.json"), format: "jsonc", key: "servers", writeMethod: "file_edit", writableTransports: ["stdio", "http"], urlKey: "url", hasTypeField: true,
      style: "json", needsPathEnv: false, restartNote: "Chạy lệnh Developer: Reload Window.", isInstalled: hasAppBundle("Visual Studio Code.app", d) || has("code"),
      installUrl: "https://code.visualstudio.com/download",
    },
    {
      appId: "windsurf", name: "Windsurf", file: path.join(h, ".codeium", "windsurf", "mcp_config.json"), format: "json", key: "mcpServers", writeMethod: "snippet_only", writableTransports: [], urlKey: "url", hasTypeField: false,
      style: "json", needsPathEnv: true, restartNote: "Làm mới trong bảng MCP của Windsurf.", isInstalled: hasAppBundle("Windsurf.app", d) || has("windsurf"),
      installUrl: "https://windsurf.com/download",
    },
    {
      appId: "orca", name: "Orca", file: null, format: null, key: "mcpServers", writeMethod: "snippet_only", writableTransports: [], urlKey: "url", hasTypeField: false, style: "orca_cli", needsPathEnv: false,
      restartNote: "Bot nhận công cụ ngay, không cần mở lại.", isInstalled: findOrcaCli(d) !== null, installUrl: "https://github.com/stablyai/orca",
    },
    {
      appId: "other", name: "Ứng dụng khác", file: null, format: null, key: "mcpServers", writeMethod: "snippet_only", writableTransports: [], urlKey: "url", hasTypeField: false, style: "json", needsPathEnv: false,
      restartNote: "Mở lại ứng dụng nếu nó không tự nhận.", isInstalled: true, installUrl: null,
    },
  ];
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
  const names = bots.map((b) => (b && typeof b === "object" ? (b as { name?: unknown }).name : undefined)).filter((n): n is string => typeof n === "string" && OrcaBotName.problemOf(n) === null);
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

/** A PATH value has a folder holding an executable npx. */
const hasNpx = (pathValue: string): boolean => pathValue.split(path.delimiter).some((dir) => dir !== "" && isExecutable(path.join(dir, "npx")));

/** The text of an app's file; null when there is none. Throws when it cannot be read. */
function readConfig(file: string): string | null {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}

/** Finds the agent apps on this machine: fixed paths under $HOME, never one from a request (ADR-0007 §9.1). */
export const AgentAppLocatorAdapter = { knownApps, findClaudeCli, parseOrcaBotList, defaultDeps, hasNpx, readConfig, exists: (file: string): boolean => fs.existsSync(file) } as const;
