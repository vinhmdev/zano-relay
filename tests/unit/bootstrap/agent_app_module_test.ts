import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { AgentAppModule, type AgentAppDeps } from "../../../src/bootstrap/agent_app_module.ts";
import { UiHttpError } from "../../../src/shared/ui/ui_response_service.ts";
import { isolatedHome, writeConfig } from "../../support/home_fixture.ts";

const { home } = isolatedHome();
const TOKEN = "zr_" + "b".repeat(36) + "7e1d";
writeConfig(path.join(home, ".config", "zano-relay", "config.yaml"), ["http:", `  token: "${TOKEN}"`].join("\n"));
writeConfig(path.join(home, ".config", "zano-relay", "instances", "cong-viec", "config.yaml"), ["http:", "  port: 8766"].join("\n"));

const BIN = path.join(home, "bin");
const APPS = path.join(home, "Applications");
fs.mkdirSync(BIN, { recursive: true });
fs.mkdirSync(APPS, { recursive: true });

/** A fake program in the test's bin folder (executable, never run). */
function installProgram(name: string): void {
  fs.writeFileSync(path.join(BIN, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
}

const deps = (over: Partial<AgentAppDeps> = {}): AgentAppDeps => ({
  home, env: { PATH: "" }, nodePath: "/Users/u/.nvm/versions/node/v24.15.0/bin/node",
  binDirs: [BIN], applicationDirs: [APPS], listOrcaBots: () => Promise.resolve(["Bot Manager", "Google Workspace"]), ...over,
});

type AppView = { app_id: string; is_installed: boolean; install_url: string | null; entries: Array<{ instance: string | null; status: string; detail: string | null }> };
const appOf = (id: string, d: AgentAppDeps = deps()): AppView => {
  const found = AgentAppModule.listApps(d).find((a) => a.app_id === id) as AppView | undefined;
  assert.ok(found, id);
  return found;
};

const PLACEHOLDER = /<[^>]*>/;

type McpFile = Record<string, Record<string, { command?: string; args?: string[]; env?: Record<string, string>; type?: string }>>;
/** A JSON snippet's servers, under `key`. */
const serversOf = (text: string, key = "mcpServers") => (JSON.parse(text) as McpFile)[key] ?? {};

test("stdio snippets use the short launcher, no absolute Node or cli.js path, and always name the instance (default too)", () => {
  const claude = AgentAppModule.snippet("claude_code", "default", "stdio", { reveal: false }, deps());
  assert.equal(claude.text, "claude mcp add --scope user zano-relay -- npx -y github:vinhmdev/zano-relay --instance default mcp");
  assert.deepEqual([claude.format, claude.action, claude.file_path, claude.file_key], ["shell", "run_command", null, null]);

  const codex = AgentAppModule.snippet("codex", "default", "stdio", { reveal: false }, deps());
  assert.equal(codex.text, "[mcp_servers.zano-relay]\ncommand = \"npx\"\nargs = [\"-y\", \"github:vinhmdev/zano-relay\", \"--instance\", \"default\", \"mcp\"]\n");
  assert.deepEqual([codex.action, codex.file_path, codex.file_key], ["paste_into_file", path.join(home, ".codex", "config.toml"), "mcp_servers"]);

  const gemini = AgentAppModule.snippet("gemini_cli", "default", "stdio", { reveal: false }, deps());
  assert.deepEqual(JSON.parse(gemini.text), { mcpServers: { "zano-relay": { command: "npx", args: ["-y", "github:vinhmdev/zano-relay", "--instance", "default", "mcp"] } } });
  assert.match(gemini.text, /"args": \["-y", "github:vinhmdev\/zano-relay", "--instance", "default", "mcp"\]/, "a short array stays on one line");
  assert.deepEqual([gemini.action, gemini.file_path, gemini.file_key], ["paste_into_file", path.join(home, ".gemini", "settings.json"), "mcpServers"]);

  for (const app of ["claude_code", "claude_desktop", "codex", "cursor", "antigravity", "gemini_cli", "vscode", "windsurf", "other"]) {
    const { text } = AgentAppModule.snippet(app, "default", "stdio", { reveal: false }, deps());
    assert.doesNotMatch(text, /cli\.js|_npx/, app);
    assert.match(text, /"--instance", "default"|--instance default/, `${app}: $ZANO_RELAY_INSTANCE must not pick the account`);
    assert.doesNotMatch(text, PLACEHOLDER, app);
  }
});

test("a named instance keeps --instance <name> and its own entry name", () => {
  const claude = AgentAppModule.snippet("claude_code", "cong-viec", "stdio", { reveal: false }, deps());
  assert.equal(claude.text, "claude mcp add --scope user zano-relay-cong-viec -- npx -y github:vinhmdev/zano-relay --instance cong-viec mcp");
  const cursor = serversOf(AgentAppModule.snippet("cursor", "cong-viec", "stdio", { reveal: false }, deps()).text);
  assert.deepEqual(cursor["zano-relay-cong-viec"]?.args, ["-y", "github:vinhmdev/zano-relay", "--instance", "cong-viec", "mcp"]);
});

test("apps opened from the Dock that do not load the shell's PATH get env.PATH with the page's Node folder; VS Code and terminal CLIs do not", () => {
  const desktop = AgentAppModule.snippet("claude_desktop", "default", "stdio", { reveal: false }, deps());
  assert.equal(desktop.file_path, path.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"));
  assert.match(desktop.text, /"env": \{ "PATH": "[^"]+" \}/, "a one-key object stays on one line");
  assert.deepEqual(serversOf(desktop.text)["zano-relay"]?.env, { PATH: "/Users/u/.nvm/versions/node/v24.15.0/bin:/usr/bin:/bin" });
  const vscode = serversOf(AgentAppModule.snippet("vscode", "default", "stdio", { reveal: false }, deps()).text, "servers");
  assert.equal(vscode["zano-relay"]?.type, "stdio");
  assert.equal(vscode["zano-relay"]?.command, "npx");
  assert.equal(vscode["zano-relay"]?.env, undefined, "VS Code resolves the login shell's environment itself");
  for (const app of ["cursor", "antigravity", "windsurf"]) {
    assert.ok(serversOf(AgentAppModule.snippet(app, "default", "stdio", { reveal: false }, deps()).text)["zano-relay"]?.env?.PATH, app);
  }
  const gemini = serversOf(AgentAppModule.snippet("gemini_cli", "default", "stdio", { reveal: false }, deps()).text);
  assert.equal(gemini["zano-relay"]?.env, undefined, "a terminal CLI has the shell's PATH");
});

test("Antigravity: the file shown and read is ~/.gemini/config/mcp_config.json when it exists (the old path is a symlink to it on current installs); an old file alone is used", () => {
  const gemini = path.join(home, ".gemini");
  const current = path.join(gemini, "config", "mcp_config.json");
  const legacy = path.join(gemini, "antigravity", "mcp_config.json");
  const elsewhere = path.join(gemini, "elsewhere.json");
  const filePath = () => AgentAppModule.snippet("antigravity", "default", "stdio", { reveal: false }, deps()).file_path;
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

    const app = AgentAppModule.listApps(deps()).find((a) => a.app_id === "antigravity");
    assert.equal(app?.restart_note, "Mở phiên Antigravity mới, hoặc làm mới trong bảng MCP của ứng dụng.");
  } finally {
    for (const p of [path.join(gemini, "config"), path.join(gemini, "antigravity"), elsewhere]) fs.rmSync(p, { recursive: true, force: true });
  }
});

test("CODEX_HOME moves the Codex file", () => {
  const codexHome = path.join(home, "codex-home");
  assert.equal(AgentAppModule.snippet("codex", "default", "stdio", { reveal: false }, deps({ env: { PATH: "", CODEX_HOME: codexHome } })).file_path, path.join(codexHome, "config.toml"));
});

test("Orca: the chosen bot goes into the command, quoted; no bot is a 422, never a placeholder", () => {
  const orca = AgentAppModule.snippet("orca", "default", "stdio", { reveal: false, bot: "Google Workspace" }, deps());
  assert.equal(orca.text, "orca bot tools add 'npx -y github:vinhmdev/zano-relay --instance default mcp' --name zano-relay --bot 'Google Workspace'");
  assert.equal(orca.action, "run_command");
  assert.equal(AgentAppModule.snippet("orca", "default", "stdio", { reveal: false, bot: "it's" }, deps()).text.endsWith("--bot 'it'\\''s'"), true);
  assert.equal(AgentAppModule.snippet("orca", "cong-viec", "stdio", { reveal: false, bot: "ops" }, deps()).text,
    "orca bot tools add 'npx -y github:vinhmdev/zano-relay --instance cong-viec mcp' --name zano-relay-cong-viec --bot ops");
  for (const bot of [undefined, "", "   ", "a\nb", "x".repeat(101), "--help", " -x"]) {
    assert.throws(() => AgentAppModule.snippet("orca", "default", "stdio", { reveal: false, ...(bot === undefined ? {} : { bot }) }, deps()),
      (err: unknown) => err instanceof UiHttpError && err.status === 422, JSON.stringify(bot));
  }
});

test("http: Claude Code gets claude mcp add --transport http with the token masked unless revealed; Codex and Orca are stdio only", () => {
  const masked = AgentAppModule.snippet("claude_code", "default", "http", { reveal: false }, deps());
  assert.equal(masked.text, "claude mcp add --scope user --transport http zano-relay http://127.0.0.1:8765/mcp --header 'Authorization: Bearer zr_…7e1d'");
  assert.ok(!masked.text.includes(TOKEN));
  assert.ok(AgentAppModule.snippet("claude_code", "default", "http", { reveal: true }, deps()).text.includes(TOKEN));
  for (const app of ["codex", "orca"]) {
    assert.throws(() => AgentAppModule.snippet(app, "default", "http", { reveal: false, bot: "ops" }, deps()), (err: unknown) => err instanceof UiHttpError && err.status === 422);
  }
});

test("installed = program on PATH or in a known bin folder, or the .app bundle; a leftover config folder alone is not", () => {
  fs.mkdirSync(path.join(home, ".gemini"), { recursive: true });
  fs.writeFileSync(path.join(home, ".gemini", "settings.json"), "{}");
  fs.mkdirSync(path.join(home, ".cursor"), { recursive: true });
  for (const id of ["claude_code", "gemini_cli", "cursor", "orca", "claude_desktop"]) assert.equal(appOf(id).is_installed, false, id);
  assert.equal(appOf("claude_code").install_url, "https://code.claude.com/docs/en/setup");

  installProgram("claude");
  fs.mkdirSync(path.join(APPS, "Cursor.app"));
  fs.mkdirSync(path.join(APPS, "Orca.app", "Contents", "Resources", "bin"), { recursive: true });
  fs.writeFileSync(path.join(APPS, "Orca.app", "Contents", "Resources", "bin", "orca"), "#!/bin/sh\n", { mode: 0o755 });
  assert.equal(appOf("claude_code").is_installed, true, "in a known bin folder");
  assert.equal(appOf("cursor").is_installed, true, "Cursor.app");
  assert.equal(appOf("orca").is_installed, true, "the CLI inside Orca.app");

  const pathDir = path.join(home, "path-bin");
  fs.mkdirSync(pathDir);
  fs.writeFileSync(path.join(pathDir, "gemini"), "#!/bin/sh\n", { mode: 0o755 });
  assert.equal(appOf("gemini_cli").is_installed, false);
  assert.equal(appOf("gemini_cli", deps({ env: { PATH: pathDir } })).is_installed, true, "on $PATH");
  fs.writeFileSync(path.join(pathDir, "codex"), "not executable", { mode: 0o644 });
  assert.equal(appOf("codex", deps({ env: { PATH: pathDir } })).is_installed, false, "a non-executable file is not a program");
});

test("entry status: npx form with --instance is current (a pinned #ref too); missing --instance, another instance, or a cli.js in npx's cache is outdated", () => {
  const file = path.join(home, ".cursor", "mcp.json");
  const write = (entry: unknown) => fs.writeFileSync(file, JSON.stringify({ mcpServers: { "zano-relay": entry } }));
  const status = () => appOf("cursor").entries.find((e) => e.instance === "default");
  installProgram("npx");
  const withNpx = { PATH: `/nope:${BIN}` };

  write({ command: "npx", args: ["-y", "github:vinhmdev/zano-relay", "--instance", "default", "mcp"], env: withNpx });
  assert.deepEqual([status()?.status, status()?.detail], ["current", null]);
  write({ command: "npx", args: ["-y", "github:vinhmdev/zano-relay#v0.1.0", "--instance", "default", "mcp"], env: withNpx });
  assert.equal(status()?.status, "current", "a pinned version is the owner's choice, not a difference");

  write({ command: "npx", args: ["-y", "github:vinhmdev/zano-relay", "mcp"], env: withNpx });
  assert.equal(status()?.status, "outdated");
  assert.match(status()?.detail ?? "", /Thiếu --instance default/);

  write({ command: "/usr/local/bin/npx", args: ["-y", "github:vinhmdev/zano-relay", "--instance", "cong-viec", "mcp"], env: withNpx });
  assert.deepEqual([status()?.status, status()?.detail], ["outdated", "Mở instance khác (cong-viec)"]);

  const node = process.execPath;
  const cache = path.join(home, ".npm", "_npx", "e8ba2272b3ca5cd5", "node_modules", "zano-relay", "dist");
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, "cli.js"), "");
  write({ command: node, args: [path.join(cache, "cli.js"), "--instance", "default", "mcp"] });
  assert.equal(status()?.status, "outdated");
  assert.match(status()?.detail ?? "", /bộ nhớ đệm của npx/);

  const clone = path.join(home, "zano-relay", "dist");
  fs.mkdirSync(clone, { recursive: true });
  fs.writeFileSync(path.join(clone, "cli.js"), "");
  write({ command: node, args: [path.join(clone, "cli.js"), "--instance", "default", "mcp"] });
  assert.equal(status()?.status, "current", "a clone's cli.js with a Node that exists still works");
  write({ command: node, args: [path.join(clone, "cli.js"), "mcp"] });
  assert.equal(status()?.status, "outdated", "without --instance, $ZANO_RELAY_INSTANCE could pick the account");
  write({ command: "/nope/node", args: [path.join(clone, "cli.js"), "--instance", "default", "mcp"] });
  assert.equal(status()?.status, "outdated");

  write({ command: "uvx", args: ["something-else"] });
  assert.deepEqual([status()?.status, status()?.detail], ["conflict", "Trùng tên với một server khác: đổi tên hoặc xoá mục đó trong Cursor rồi dán lại đoạn bên dưới."]);
});

test("review: a trailing \"--read-only\" (mcp --read-only, as the README says) is current with a chỉ đọc detail; other extra args stay outdated", () => {
  const file = path.join(home, ".cursor", "mcp.json");
  const write = (args: string[]) => fs.writeFileSync(file, JSON.stringify({ mcpServers: { "zano-relay": { command: "npx", args, env: { PATH: BIN } } } }));
  const status = () => appOf("cursor").entries.find((e) => e.instance === "default");
  installProgram("npx");
  const stock = ["-y", "github:vinhmdev/zano-relay", "--instance", "default", "mcp"];
  try {
    write(stock);
    assert.deepEqual([status()?.status, status()?.detail], ["current", null]);
    write([...stock, "--read-only"]);
    assert.equal(status()?.status, "current");
    assert.match(status()?.detail ?? "", /chỉ đọc/i);
    write([...stock, "--http"]);
    assert.equal(status()?.status, "outdated");
    assert.match(status()?.detail ?? "", /Tham số khác/);
    write([...stock, "--read-only", "--http"]);
    assert.equal(status()?.status, "outdated", "only one trailing --read-only is accepted");
    write(["-y", "github:vinhmdev/zano-relay", "--read-only", "--instance", "default", "mcp"]);
    assert.equal(status()?.status, "outdated", "--read-only is an option of mcp, so it comes after it");

    // a cli.js entry from a clone may carry it too
    const clone = path.join(home, "zano-relay-ro", "dist");
    fs.mkdirSync(clone, { recursive: true });
    fs.writeFileSync(path.join(clone, "cli.js"), "");
    fs.writeFileSync(file, JSON.stringify({ mcpServers: { "zano-relay": { command: process.execPath, args: [path.join(clone, "cli.js"), "--instance", "default", "mcp", "--read-only"] } } }));
    assert.equal(status()?.status, "current");
    assert.match(status()?.detail ?? "", /chỉ đọc/i);
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test("review: the snippet for an app whose entry is read-only keeps \"--read-only\", so pasting or running it again does not drop the mode", () => {
  installProgram("npx");
  const stock = ["-y", "github:vinhmdev/zano-relay", "--instance", "default", "mcp"];
  const cursorFile = path.join(home, ".cursor", "mcp.json");
  const claudeFile = path.join(home, ".claude.json");
  try {
    fs.writeFileSync(cursorFile, JSON.stringify({ mcpServers: { "zano-relay": { command: "npx", args: [...stock, "--read-only"], env: { PATH: "/nope" } } } }));
    assert.equal(appOf("cursor").entries.find((e) => e.instance === "default")?.status, "outdated", "env.PATH without npx");
    const cursor = serversOf(AgentAppModule.snippet("cursor", "default", "stdio", { reveal: false }, deps()).text);
    assert.deepEqual(cursor["zano-relay"]?.args, [...stock, "--read-only"]);
    // another instance's snippet is not affected
    assert.deepEqual(serversOf(AgentAppModule.snippet("cursor", "cong-viec", "stdio", { reveal: false }, deps()).text)["zano-relay-cong-viec"]?.args?.at(-1), "mcp");

    fs.writeFileSync(claudeFile, JSON.stringify({ mcpServers: { "zano-relay": { type: "stdio", command: "npx", args: [...stock, "--read-only"] } } }));
    assert.equal(AgentAppModule.snippet("claude_code", "default", "stdio", { reveal: false }, deps()).text,
      "claude mcp remove --scope user zano-relay && claude mcp add --scope user zano-relay -- npx -y github:vinhmdev/zano-relay --instance default mcp --read-only");
    fs.writeFileSync(claudeFile, JSON.stringify({ mcpServers: { "zano-relay": { type: "stdio", command: "npx", args: stock } } }));
    assert.match(AgentAppModule.snippet("claude_code", "default", "stdio", { reveal: false }, deps()).text, / mcp$/, "a full entry stays full");
  } finally {
    fs.rmSync(cursorFile, { force: true });
    fs.rmSync(claudeFile, { force: true });
  }
});

test("apps that need env.PATH: an npx entry without it, or whose folders hold no npx, is outdated; VS Code does not need it", () => {
  installProgram("npx");
  const args = ["-y", "github:vinhmdev/zano-relay", "--instance", "default", "mcp"];
  const cursorFile = path.join(home, ".cursor", "mcp.json");
  const cursor = () => appOf("cursor").entries.find((e) => e.instance === "default");
  fs.writeFileSync(cursorFile, JSON.stringify({ mcpServers: { "zano-relay": { command: "npx", args } } }));
  assert.equal(cursor()?.status, "outdated");
  assert.match(cursor()?.detail ?? "", /Thiếu env\.PATH có npx/);
  fs.writeFileSync(cursorFile, JSON.stringify({ mcpServers: { "zano-relay": { command: "npx", args, env: { PATH: "/nope:/also-nope" } } } }));
  assert.equal(cursor()?.status, "outdated", "no folder on env.PATH holds npx");
  fs.writeFileSync(cursorFile, JSON.stringify({ mcpServers: { "zano-relay": { command: "npx", args, env: { PATH: BIN } } } }));
  assert.equal(cursor()?.status, "current");

  const vscodeFile = path.join(home, "Library", "Application Support", "Code", "User", "mcp.json");
  fs.mkdirSync(path.dirname(vscodeFile), { recursive: true });
  fs.writeFileSync(vscodeFile, JSON.stringify({ servers: { "zano-relay": { type: "stdio", command: "npx", args } } }));
  assert.equal(appOf("vscode").entries.find((e) => e.instance === "default")?.status, "current");
});

test("Claude Code: an existing Zano-relay entry is replaced (remove && add, one command); missing or someone else's: add only", () => {
  const claudeFile = path.join(home, ".claude.json");
  const add = "claude mcp add --scope user zano-relay -- npx -y github:vinhmdev/zano-relay --instance default mcp";
  const text = () => AgentAppModule.snippet("claude_code", "default", "stdio", { reveal: false }, deps()).text;
  try {
    assert.equal(text(), add);
    fs.writeFileSync(claudeFile, JSON.stringify({ mcpServers: { "zano-relay": { type: "stdio", command: "npx", args: ["-y", "github:vinhmdev/zano-relay", "mcp"] } } }));
    assert.equal(text(), `claude mcp remove --scope user zano-relay && ${add}`);
    assert.match(AgentAppModule.snippet("claude_code", "default", "http", { reveal: false }, deps()).text, /^claude mcp remove --scope user zano-relay && claude mcp add --scope user --transport http /);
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

test("Orca bots: names from `orca bot list --json`; a failing CLI is an empty list the page can fall back from", async () => {
  assert.deepEqual(await AgentAppModule.listOrcaBots(deps()), { bot_names: ["Bot Manager", "Google Workspace"], is_list_available: true });
  assert.deepEqual(await AgentAppModule.listOrcaBots(deps({ listOrcaBots: () => Promise.reject(new Error("no runtime")) })), { bot_names: [], is_list_available: false });
  const stdout = JSON.stringify({ ok: true, result: { bots: [{ name: "A" }, { name: "B b" }, { name: "A" }, { name: 3 }, { id: "x" }, { name: "bad\u0007" }] } });
  assert.deepEqual(AgentAppModule.parseOrcaBotList(stdout), ["A", "B b"]);
  assert.deepEqual(AgentAppModule.parseOrcaBotList("not json"), []);
  assert.deepEqual(AgentAppModule.parseOrcaBotList("{\"result\":{}}"), []);
});
