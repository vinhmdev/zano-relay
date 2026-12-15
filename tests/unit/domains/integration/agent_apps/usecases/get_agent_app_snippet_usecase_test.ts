import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { AgentAppError } from "../../../../../../src/domains/integration/agent_apps/models/agent_app_model.ts";
import { GetAgentAppSnippetUseCase } from "../../../../../../src/domains/integration/agent_apps/usecases/get_agent_app_snippet_usecase.ts";
import { ListAgentAppsUseCase } from "../../../../../../src/domains/integration/agent_apps/usecases/list_agent_apps_usecase.ts";
import { agentAppHome } from "../../../../../support/agent_app_fixture.ts";

const { home, token: TOKEN, deps, installProgram, appOf } = agentAppHome();

const PLACEHOLDER = /<[^>]*>/;

type McpFile = Record<string, Record<string, { command?: string; args?: string[]; env?: Record<string, string>; type?: string }>>;
/** A JSON snippet's servers, under `key`. */
const serversOf = (text: string, key = "mcpServers") => (JSON.parse(text) as McpFile)[key] ?? {};

test("stdio snippets use the short launcher, no absolute Node or cli.js path, and always name the instance (default too)", () => {
  const claude = GetAgentAppSnippetUseCase.execute("claude_code", "default", "stdio", { reveal: false }, deps());
  assert.equal(claude.text, "claude mcp add --scope user zano-relay -- npx -y github:vinhmdev/zano-relay --instance default mcp");
  assert.deepEqual([claude.format, claude.action, claude.file_path, claude.file_key], ["shell", "run_command", null, null]);

  const codex = GetAgentAppSnippetUseCase.execute("codex", "default", "stdio", { reveal: false }, deps());
  assert.equal(codex.text, "[mcp_servers.zano-relay]\ncommand = \"npx\"\nargs = [\"-y\", \"github:vinhmdev/zano-relay\", \"--instance\", \"default\", \"mcp\"]\n");
  assert.deepEqual([codex.action, codex.file_path, codex.file_key], ["paste_into_file", path.join(home, ".codex", "config.toml"), "mcp_servers"]);

  const gemini = GetAgentAppSnippetUseCase.execute("gemini_cli", "default", "stdio", { reveal: false }, deps());
  assert.deepEqual(JSON.parse(gemini.text), { mcpServers: { "zano-relay": { command: "npx", args: ["-y", "github:vinhmdev/zano-relay", "--instance", "default", "mcp"] } } });
  assert.match(gemini.text, /"args": \["-y", "github:vinhmdev\/zano-relay", "--instance", "default", "mcp"\]/, "a short array stays on one line");
  assert.deepEqual([gemini.action, gemini.file_path, gemini.file_key], ["paste_into_file", path.join(home, ".gemini", "settings.json"), "mcpServers"]);

  for (const app of ["claude_code", "claude_desktop", "codex", "cursor", "antigravity", "gemini_cli", "vscode", "windsurf", "other"]) {
    const { text } = GetAgentAppSnippetUseCase.execute(app, "default", "stdio", { reveal: false }, deps());
    assert.doesNotMatch(text, /cli\.js|_npx/, app);
    assert.match(text, /"--instance", "default"|--instance default/, `${app}: $ZANO_RELAY_INSTANCE must not pick the account`);
    assert.doesNotMatch(text, PLACEHOLDER, app);
  }
});

test("a named instance keeps --instance <name> and its own entry name", () => {
  const claude = GetAgentAppSnippetUseCase.execute("claude_code", "cong-viec", "stdio", { reveal: false }, deps());
  assert.equal(claude.text, "claude mcp add --scope user zano-relay-cong-viec -- npx -y github:vinhmdev/zano-relay --instance cong-viec mcp");
  const cursor = serversOf(GetAgentAppSnippetUseCase.execute("cursor", "cong-viec", "stdio", { reveal: false }, deps()).text);
  assert.deepEqual(cursor["zano-relay-cong-viec"]?.args, ["-y", "github:vinhmdev/zano-relay", "--instance", "cong-viec", "mcp"]);
});

test("apps opened from the Dock that do not load the shell's PATH get env.PATH with the page's Node folder; VS Code and terminal CLIs do not", () => {
  const desktop = GetAgentAppSnippetUseCase.execute("claude_desktop", "default", "stdio", { reveal: false }, deps());
  assert.equal(desktop.file_path, path.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"));
  assert.match(desktop.text, /"env": \{ "PATH": "[^"]+" \}/, "a one-key object stays on one line");
  assert.deepEqual(serversOf(desktop.text)["zano-relay"]?.env, { PATH: "/Users/u/.nvm/versions/node/v24.15.0/bin:/usr/bin:/bin" });
  const vscode = serversOf(GetAgentAppSnippetUseCase.execute("vscode", "default", "stdio", { reveal: false }, deps()).text, "servers");
  assert.equal(vscode["zano-relay"]?.type, "stdio");
  assert.equal(vscode["zano-relay"]?.command, "npx");
  assert.equal(vscode["zano-relay"]?.env, undefined, "VS Code resolves the login shell's environment itself");
  for (const app of ["cursor", "antigravity", "windsurf"]) {
    assert.ok(serversOf(GetAgentAppSnippetUseCase.execute(app, "default", "stdio", { reveal: false }, deps()).text)["zano-relay"]?.env?.PATH, app);
  }
  const gemini = serversOf(GetAgentAppSnippetUseCase.execute("gemini_cli", "default", "stdio", { reveal: false }, deps()).text);
  assert.equal(gemini["zano-relay"]?.env, undefined, "a terminal CLI has the shell's PATH");
});

test("Antigravity: the file shown and read is ~/.gemini/config/mcp_config.json when it exists (the old path is a symlink to it on current installs); an old file alone is used", () => {
  const gemini = path.join(home, ".gemini");
  const current = path.join(gemini, "config", "mcp_config.json");
  const legacy = path.join(gemini, "antigravity", "mcp_config.json");
  const elsewhere = path.join(gemini, "elsewhere.json");
  const filePath = () => GetAgentAppSnippetUseCase.execute("antigravity", "default", "stdio", { reveal: false }, deps()).file_path;
  const statusOf = () => appOf("antigravity").entries.find((e) => e.instance === "default")?.status;
  try {
    assert.equal(filePath(), current, "no file yet: where agy creates it");

    fs.mkdirSync(path.dirname(legacy), { recursive: true });
    fs.writeFileSync(legacy, JSON.stringify({ mcpServers: { "zano-relay": { command: "uvx", args: ["x"] } } }));
    assert.equal(filePath(), legacy, "only the old file: that one");
    assert.equal(statusOf(), "conflict", "and its entries are read");

    fs.rmSync(legacy);
    fs.mkdirSync(path.dirname(current), { recursive: true });
    fs.writeFileSync(current, JSON.stringify({ mcpServers: {} }));
    fs.symlinkSync(current, legacy);
    assert.equal(filePath(), current, "old path is a symlink to the new file: the new file");
    assert.equal(statusOf(), "missing");

    fs.rmSync(legacy);
    assert.equal(filePath(), current, "only the new file: that one");

    fs.rmSync(current);
    fs.writeFileSync(elsewhere, JSON.stringify({ mcpServers: {} }));
    fs.symlinkSync(elsewhere, legacy);
    assert.equal(filePath(), fs.realpathSync(elsewhere), "an old-path symlink elsewhere is followed to its target");

    const app = ListAgentAppsUseCase.execute(deps()).find((a) => a.app_id === "antigravity");
    assert.equal(app?.restart_note, "Mở phiên Antigravity mới, hoặc làm mới trong bảng MCP của ứng dụng.");
  } finally {
    for (const p of [path.join(gemini, "config"), path.join(gemini, "antigravity"), elsewhere]) fs.rmSync(p, { recursive: true, force: true });
  }
});

test("CODEX_HOME moves the Codex file", () => {
  const codexHome = path.join(home, "codex-home");
  assert.equal(GetAgentAppSnippetUseCase.execute("codex", "default", "stdio", { reveal: false }, deps({ env: { PATH: "", CODEX_HOME: codexHome } })).file_path, path.join(codexHome, "config.toml"));
});

test("Orca: the chosen bot goes into the command, quoted; no bot is refused, never a placeholder", () => {
  const orca = GetAgentAppSnippetUseCase.execute("orca", "default", "stdio", { reveal: false, bot: "Google Workspace" }, deps());
  assert.equal(orca.text, "orca bot tools add 'npx -y github:vinhmdev/zano-relay --instance default mcp' --name zano-relay --bot 'Google Workspace'");
  assert.equal(orca.action, "run_command");
  assert.equal(GetAgentAppSnippetUseCase.execute("orca", "default", "stdio", { reveal: false, bot: "it's" }, deps()).text.endsWith("--bot 'it'\\''s'"), true);
  assert.equal(GetAgentAppSnippetUseCase.execute("orca", "cong-viec", "stdio", { reveal: false, bot: "ops" }, deps()).text,
    "orca bot tools add 'npx -y github:vinhmdev/zano-relay --instance cong-viec mcp' --name zano-relay-cong-viec --bot ops");
  for (const bot of [undefined, "", "   ", "a\nb", "x".repeat(101), "--help", " -x"]) {
    assert.throws(() => GetAgentAppSnippetUseCase.execute("orca", "default", "stdio", { reveal: false, ...(bot === undefined ? {} : { bot }) }, deps()),
      (err: unknown) => err instanceof AgentAppError && err.problem === "invalid", JSON.stringify(bot));
  }
});

test("http: Claude Code gets claude mcp add --transport http with the token masked unless revealed; Codex and Orca are stdio only", () => {
  const masked = GetAgentAppSnippetUseCase.execute("claude_code", "default", "http", { reveal: false }, deps());
  assert.equal(masked.text, "claude mcp add --scope user --transport http zano-relay http://127.0.0.1:8765/mcp --header 'Authorization: Bearer zr_…7e1d'");
  assert.ok(!masked.text.includes(TOKEN));
  assert.ok(GetAgentAppSnippetUseCase.execute("claude_code", "default", "http", { reveal: true }, deps()).text.includes(TOKEN));
  for (const app of ["codex", "orca"]) {
    assert.throws(() => GetAgentAppSnippetUseCase.execute(app, "default", "http", { reveal: false, bot: "ops" }, deps()), (err: unknown) => err instanceof AgentAppError && err.problem === "invalid");
  }
});

test("review: the snippet for an app whose entry is read-only keeps \"--read-only\", so pasting or running it again does not drop the mode", () => {
  installProgram("npx");
  const stock = ["-y", "github:vinhmdev/zano-relay", "--instance", "default", "mcp"];
  const cursorFile = path.join(home, ".cursor", "mcp.json");
  fs.mkdirSync(path.dirname(cursorFile), { recursive: true });
  const claudeFile = path.join(home, ".claude.json");
  try {
    fs.writeFileSync(cursorFile, JSON.stringify({ mcpServers: { "zano-relay": { command: "npx", args: [...stock, "--read-only"], env: { PATH: "/nope" } } } }));
    assert.equal(appOf("cursor").entries.find((e) => e.instance === "default")?.status, "outdated", "env.PATH without npx");
    const cursor = serversOf(GetAgentAppSnippetUseCase.execute("cursor", "default", "stdio", { reveal: false }, deps()).text);
    assert.deepEqual(cursor["zano-relay"]?.args, [...stock, "--read-only"]);
    // another instance's snippet is not affected
    assert.deepEqual(serversOf(GetAgentAppSnippetUseCase.execute("cursor", "cong-viec", "stdio", { reveal: false }, deps()).text)["zano-relay-cong-viec"]?.args?.at(-1), "mcp");

    fs.writeFileSync(claudeFile, JSON.stringify({ mcpServers: { "zano-relay": { type: "stdio", command: "npx", args: [...stock, "--read-only"] } } }));
    assert.equal(GetAgentAppSnippetUseCase.execute("claude_code", "default", "stdio", { reveal: false }, deps()).text,
      "claude mcp remove --scope user zano-relay && claude mcp add --scope user zano-relay -- npx -y github:vinhmdev/zano-relay --instance default mcp --read-only");
    fs.writeFileSync(claudeFile, JSON.stringify({ mcpServers: { "zano-relay": { type: "stdio", command: "npx", args: stock } } }));
    assert.match(GetAgentAppSnippetUseCase.execute("claude_code", "default", "stdio", { reveal: false }, deps()).text, / mcp$/, "a full entry stays full");
  } finally {
    fs.rmSync(cursorFile, { force: true });
    fs.rmSync(claudeFile, { force: true });
  }
});

test("Claude Code: an existing Zano-relay entry is replaced (remove && add, one command); missing or someone else's: add only", () => {
  const claudeFile = path.join(home, ".claude.json");
  const add = "claude mcp add --scope user zano-relay -- npx -y github:vinhmdev/zano-relay --instance default mcp";
  const text = () => GetAgentAppSnippetUseCase.execute("claude_code", "default", "stdio", { reveal: false }, deps()).text;
  try {
    assert.equal(text(), add);
    fs.writeFileSync(claudeFile, JSON.stringify({ mcpServers: { "zano-relay": { type: "stdio", command: "npx", args: ["-y", "github:vinhmdev/zano-relay", "mcp"] } } }));
    assert.equal(text(), `claude mcp remove --scope user zano-relay && ${add}`);
    assert.match(GetAgentAppSnippetUseCase.execute("claude_code", "default", "http", { reveal: false }, deps()).text, /^claude mcp remove --scope user zano-relay && claude mcp add --scope user --transport http /);
    fs.writeFileSync(claudeFile, JSON.stringify({ mcpServers: { "zano-relay": { command: "uvx", args: ["another-tool"] } } }));
    assert.equal(text(), add, "a same-named entry that is not Zano-relay is never removed");
    const blocked = appOf("claude_code").entries.find((e) => e.instance === "default");
    assert.deepEqual(
      [blocked?.status, blocked?.detail],
      ["conflict", "Trùng tên với một server khác: đổi tên hoặc xoá mục đó trong Claude Code rồi chạy lại lệnh."],
      "add would fail with 'already exists': the card says what to do instead",
    );
  } finally {
    fs.rmSync(claudeFile, { force: true });
  }
});
