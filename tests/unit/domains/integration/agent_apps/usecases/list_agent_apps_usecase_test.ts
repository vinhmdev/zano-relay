import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { AgentAppLocatorAdapter } from "../../../../../../src/domains/integration/agent_apps/adapters/agent_app_locator_adapter.ts";
import { ListAgentAppsUseCase } from "../../../../../../src/domains/integration/agent_apps/usecases/list_agent_apps_usecase.ts";
import { agentAppHome } from "../../../../../support/agent_app_fixture.ts";

const { home, bin: BIN, apps: APPS, deps, installProgram, appOf } = agentAppHome();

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

test("Orca bots: names from `orca bot list --json`; a failing CLI is an empty list the page can fall back from", async () => {
  assert.deepEqual(await ListAgentAppsUseCase.listOrcaBots(deps()), { bot_names: ["Bot Manager", "Google Workspace"], is_list_available: true });
  assert.deepEqual(await ListAgentAppsUseCase.listOrcaBots(deps({ listOrcaBots: () => Promise.reject(new Error("no runtime")) })), { bot_names: [], is_list_available: false });
  const stdout = JSON.stringify({ ok: true, result: { bots: [{ name: "A" }, { name: "B b" }, { name: "A" }, { name: 3 }, { id: "x" }, { name: "bad\u0007" }] } });
  assert.deepEqual(AgentAppLocatorAdapter.parseOrcaBotList(stdout), ["A", "B b"]);
  assert.deepEqual(AgentAppLocatorAdapter.parseOrcaBotList("not json"), []);
  assert.deepEqual(AgentAppLocatorAdapter.parseOrcaBotList("{\"result\":{}}"), []);
});
