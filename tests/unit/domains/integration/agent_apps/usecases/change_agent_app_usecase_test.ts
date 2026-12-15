import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { AgentAppError, type AgentAppProblem } from "../../../../../../src/domains/integration/agent_apps/models/agent_app_model.ts";
import { ChangeAgentAppUseCase } from "../../../../../../src/domains/integration/agent_apps/usecases/change_agent_app_usecase.ts";
import { agentAppHome } from "../../../../../support/agent_app_fixture.ts";

const { home, token: TOKEN, apps, bin, deps, installProgram, appOf } = agentAppHome();
const CURSOR = path.join(home, ".cursor", "mcp.json");
const CLAUDE = path.join(home, ".claude.json");
const LOG = path.join(home, ".config", "zano-relay", "agent_connections.log");
const ARGS = ["-y", "github:vinhmdev/zano-relay", "--instance", "default", "mcp"];
const PATH_ENV = { PATH: "/Users/u/.nvm/versions/node/v24.15.0/bin:/usr/bin:/bin" };
const CALLS = path.join(home, "claude-calls.jsonl");
/** Does what claude 2.1.347 was seen doing: add-json refuses a name in use, remove refuses a missing one. */
const FAKE_CLAUDE = `#!${process.execPath}
const fs = require("node:fs");
const [, , ...a] = process.argv;
fs.appendFileSync(${JSON.stringify(CALLS)}, JSON.stringify({ a, cwd: process.cwd(), home: process.env.HOME }) + "\\n");
const file = ${JSON.stringify(CLAUDE)};
const doc = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
const servers = (doc.mcpServers ??= {});
const name = a[4];
if (a[1] === "add-json") {
  if (fs.existsSync(${JSON.stringify(path.join(home, "refuse-add"))}) && !a[5].includes("--old")) { console.error("boom add"); process.exit(1); }
  if (servers[name]) { console.error("MCP server " + name + " already exists in user config"); process.exit(1); }
  servers[name] = JSON.parse(a[5]);
} else { if (!servers[name]) process.exit(1); delete servers[name]; }
fs.writeFileSync(file, JSON.stringify(doc, null, 2));
`;

let now = Date.UTC(2026, 11, 15, 8, 0, 0);
let changes: ChangeAgentAppUseCase;

beforeEach(() => {
  for (const p of [CURSOR, CLAUDE, LOG, CALLS, path.join(home, "refuse-add"), path.dirname(CURSOR), path.join(apps, "Cursor.app")]) fs.rmSync(p, { recursive: true, force: true });
  fs.mkdirSync(path.join(apps, "Cursor.app"));
  installProgram("npx");
  installProgram("claude", FAKE_CLAUDE);
  changes = new ChangeAgentAppUseCase(() => deps(), () => now);
});

const refusedAs = (problem: AgentAppProblem) => (err: unknown): boolean => err instanceof AgentAppError && err.problem === problem;
const servers = (file: string, key = "mcpServers") => (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, Record<string, unknown>>)[key] ?? {};
const writeCursor = (doc: unknown) => {
  fs.mkdirSync(path.dirname(CURSOR), { recursive: true });
  fs.writeFileSync(CURSOR, typeof doc === "string" ? doc : JSON.stringify(doc, null, 2));
};
const logLines = () => fs.readFileSync(LOG, "utf8").trimEnd().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
const modeOf = (file: string) => fs.statSync(file).mode & 0o777;

test("add to a file that is not there yet: nothing is written before apply; then a 0600 file, verified, logged, no backup", async () => {
  const plan = changes.plan("cursor", { action: "add", instance: "default" });
  assert.equal(fs.existsSync(CURSOR), false, "planning writes nothing");
  assert.equal(fs.existsSync(LOG), false);
  assert.deepEqual([plan.sha256, plan.backupPath, plan.entryName], [null, null, "zano-relay"]);
  const done = await changes.apply("cursor", plan.id);
  assert.deepEqual([done.isVerified, done.backupPath], [true, null]);
  assert.deepEqual(servers(CURSOR), { "zano-relay": { command: "npx", args: ARGS, env: PATH_ENV } });
  assert.equal(modeOf(CURSOR), 0o600);
  assert.equal(modeOf(LOG), 0o600);
  assert.deepEqual(logLines().map((l) => [l.app, l.action, l.instance, l.transport, l.sha256_before, l.is_verified]), [["cursor", "add", "default", "stdio", null, true]]);
});

test("a plan is used once, lives 5 minutes, and belongs to its app", async () => {
  const first = changes.plan("cursor", { action: "add", instance: "default" });
  assert.throws(() => changes.apply("vscode", first.id), refusedAs("plan_expired"));
  await changes.apply("cursor", first.id);
  assert.throws(() => changes.apply("cursor", first.id), refusedAs("plan_expired"), "used");
  const late = changes.plan("cursor", { action: "remove", instance: "default" });
  now += 5 * 60_000;
  assert.throws(() => changes.apply("cursor", late.id), refusedAs("plan_expired"), "too old");
});

test("the file changed after the plan: nothing is written, no backup, no log line", async () => {
  writeCursor({ mcpServers: {} });
  const plan = changes.plan("cursor", { action: "add", instance: "default" });
  writeCursor({ mcpServers: { git: { command: "uvx" } } });
  await assert.rejects(changes.apply("cursor", plan.id), refusedAs("file_changed"));
  assert.deepEqual(servers(CURSOR), { git: { command: "uvx" } });
  assert.deepEqual(fs.readdirSync(path.dirname(CURSOR)), ["mcp.json"]);
  assert.equal(fs.existsSync(LOG), false);
});

test("update keeps the owner's own settings, env and --read-only, other servers and the file's mode; the old file is backed up 0600", async () => {
  const old = { mcpServers: { git: { command: "uvx", env: { K: "SECRET" } }, "zano-relay": { command: "npx", args: ["-y", "github:vinhmdev/zano-relay", "--instance", "default", "mcp", "--read-only"], env: { PATH: "/nope", MINE: "1" }, disabled: true } } };
  writeCursor(old);
  fs.chmodSync(CURSOR, 0o644);
  const before = fs.readFileSync(CURSOR, "utf8");
  const plan = changes.plan("cursor", { action: "update", instance: "default" });
  assert.doesNotMatch(plan.diff, /SECRET/);
  const done = await changes.apply("cursor", plan.id);
  assert.deepEqual(servers(CURSOR), { git: old.mcpServers.git, "zano-relay": { command: "npx", args: [...ARGS, "--read-only"], env: { ...PATH_ENV, MINE: "1" }, disabled: true } });
  assert.equal(modeOf(CURSOR), 0o644);
  assert.ok(done.backupPath);
  assert.equal(fs.readFileSync(done.backupPath, "utf8"), before);
  assert.equal(modeOf(done.backupPath), 0o600);
  assert.throws(() => changes.plan("cursor", { action: "update", instance: "default" }), refusedAs("refused"), "nothing left to change");
});

test("http: the token is in the file only, never in the plan's diff or the log, and the file is closed to other users", async () => {
  writeCursor({ mcpServers: {} });
  fs.chmodSync(CURSOR, 0o644);
  const plan = changes.plan("cursor", { action: "add", instance: "default", transport: "http" });
  assert.match(plan.diff, /Bearer zr_…7e1d/);
  assert.ok(!plan.diff.includes(TOKEN));
  await changes.apply("cursor", plan.id);
  assert.deepEqual(servers(CURSOR)["zano-relay"], { url: "http://127.0.0.1:8765/mcp", headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.equal(modeOf(CURSOR), 0o600);
  assert.ok(!fs.readFileSync(LOG, "utf8").includes(TOKEN));
  assert.throws(() => changes.plan("cursor", { action: "add", instance: "cong-viec", transport: "http" }), refusedAs("refused"), "that instance has no token");
  now += 1000;
  const back = changes.plan("cursor", { action: "update", instance: "default", transport: "stdio" });
  await changes.apply("cursor", back.id);
  assert.deepEqual(servers(CURSOR)["zano-relay"], { command: "npx", args: ARGS, env: PATH_ENV }, "no header left behind");
});

test("entries that are not ours are never touched: same name, Orca's, a value that is no object, a broken file, a name written twice", () => {
  const plan = (action: "add" | "update" | "remove") => changes.plan("cursor", { action, instance: "default" });
  for (const foreign of [{ command: "uvx", args: ["x"] }, 5, null]) {
    writeCursor({ mcpServers: { "zano-relay": foreign } });
    for (const action of ["add", "update", "remove"] as const) assert.throws(() => plan(action), refusedAs("entry_conflict"), `${action} ${JSON.stringify(foreign)}`);
  }
  writeCursor({ mcpServers: { "zano-relay": { command: "npx", args: ARGS, env: { PATH: bin } } } });
  assert.throws(() => plan("add"), refusedAs("entry_conflict"), "already there");
  writeCursor({ mcpServers: { "zano-relay-orca-78b399": { command: "npx", args: ARGS } } });
  assert.throws(() => plan("remove"), refusedAs("refused"), "Orca's copy does not count as ours");
  for (const broken of ["{ oops", "[]", "{\"mcpServers\": [], \"a\": 1}", "{\"mcpServers\":{\"zano-relay\":{},\"zano-relay\":{}}}"]) {
    writeCursor(broken);
    assert.throws(() => plan("add"), (err: unknown) => err instanceof AgentAppError && ["unparseable_file", "entry_conflict"].includes(err.problem), broken);
    assert.equal(fs.readFileSync(CURSOR, "utf8"), broken);
  }
});

test("a symlink out of $HOME is refused; one inside is written through and stays a symlink", async () => {
  const outside = fs.mkdtempSync(path.join(path.dirname(home), "zr-outside-"));
  try {
    fs.mkdirSync(path.dirname(CURSOR), { recursive: true });
    fs.writeFileSync(path.join(outside, "mcp.json"), "{}");
    fs.symlinkSync(path.join(outside, "mcp.json"), CURSOR);
    assert.throws(() => changes.plan("cursor", { action: "add", instance: "default" }), refusedAs("path_outside_home"));
    fs.rmSync(CURSOR);
    fs.symlinkSync(path.join(outside, "gone.json"), CURSOR);
    assert.throws(() => changes.plan("cursor", { action: "add", instance: "default" }), refusedAs("path_outside_home"), "a dangling link");
    fs.rmSync(path.dirname(CURSOR), { recursive: true });
    fs.symlinkSync(outside, path.dirname(CURSOR));
    assert.throws(() => changes.plan("cursor", { action: "add", instance: "default" }), refusedAs("path_outside_home"), "the folder itself is the link");
    fs.rmSync(path.dirname(CURSOR));

    const dotfiles = path.join(home, "dotfiles");
    fs.mkdirSync(dotfiles, { recursive: true });
    fs.writeFileSync(path.join(dotfiles, "mcp.json"), "{}");
    fs.mkdirSync(path.dirname(CURSOR), { recursive: true });
    fs.symlinkSync(path.join(dotfiles, "mcp.json"), CURSOR);
    const done = await changes.apply("cursor", changes.plan("cursor", { action: "add", instance: "default" }).id);
    assert.equal(fs.lstatSync(CURSOR).isSymbolicLink(), true);
    assert.equal(path.dirname(done.backupPath ?? ""), fs.realpathSync(dotfiles), "the backup sits beside the real file");
    assert.ok(servers(path.join(dotfiles, "mcp.json"))["zano-relay"]);
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("five backups are kept; restore brings one back byte for byte, backs up the current file first, and repairs a broken one", async () => {
  writeCursor({});
  for (let i = 0; i < 4; i++) {
    for (const action of ["add", "remove"] as const) {
      now += 1000;
      await changes.apply("cursor", changes.plan("cursor", { action, instance: "default" }).id);
    }
  }
  const kept = changes.backups("cursor");
  assert.equal(kept.length, 5);
  assert.ok(kept.every((b, i) => i === 0 || b.createdAt < (kept[i - 1]?.createdAt ?? 0)), "newest first");

  const withEntry = kept.find((b) => fs.readFileSync(b.path, "utf8").includes("zano-relay"));
  assert.ok(withEntry);
  const wanted = fs.readFileSync(withEntry.path, "utf8");
  writeCursor("{ broken");
  now += 1000;
  const plan = changes.plan("cursor", { action: "restore", backupId: withEntry.id });
  const done = await changes.apply("cursor", plan.id);
  assert.equal(fs.readFileSync(CURSOR, "utf8"), wanted);
  assert.equal(fs.readFileSync(done.backupPath ?? "", "utf8"), "{ broken");
  assert.equal(changes.backups("cursor").length, 5);
  assert.throws(() => changes.plan("cursor", { action: "restore", backupId: "../../etc/passwd" }), refusedAs("refused"));
  assert.throws(() => changes.plan("cursor", { action: "restore", backupId: withEntry.id }), refusedAs("refused"), "same content, or already dropped");
});

test("a restore that would change an entry managed by Orca is refused", async () => {
  const orca = (v: string) => ({ "x-orca-78b399": { command: v } });
  writeCursor({ mcpServers: orca("old") });
  now += 1000;
  await changes.apply("cursor", changes.plan("cursor", { action: "add", instance: "default" }).id);
  const [backup] = changes.backups("cursor");
  writeCursor({ mcpServers: orca("new") });
  assert.throws(() => changes.plan("cursor", { action: "restore", backupId: backup?.id }), refusedAs("managed_elsewhere"));
  writeCursor("{ \"other-orca-78b399\": ");
  assert.throws(() => changes.plan("cursor", { action: "restore", backupId: backup?.id }), refusedAs("managed_elsewhere"), "a broken file that names one the backup lacks");
});

test("a broken file that names an Orca entry is never restored over: what that entry says cannot be read from it", async () => {
  const orca = (v: string) => `"gh-orca-ab1": { "command": "${v}" }`;
  writeCursor(`{ "mcpServers": { ${orca("old")} } }`);
  now += 1000;
  await changes.apply("cursor", changes.plan("cursor", { action: "add", instance: "default" }).id);
  const [backup] = changes.backups("cursor");
  assert.ok(backup);
  const unsure = {
    "other content and a trailing comma": `{ "mcpServers": { ${orca("NEW")}, } }`,
    "same content and a trailing comma": `{ "mcpServers": { ${orca("old")}, } }`,
    "the name written with an escape": `{ "mcpServers": { ${orca("NEW").replace("orca", "\\u006frca")}, } }`,
    "valid, but the entry is there twice and only the last one is like the backup": `{ "mcpServers": { ${orca("NEW")}, ${orca("old")} } }`,
    "broken and without the entry, which the restore would bring back": "{ broken",
  };
  for (const [why, text] of Object.entries(unsure)) {
    writeCursor(text);
    assert.throws(() => changes.plan("cursor", { action: "restore", backupId: backup.id }), (err: unknown) => refusedAs("managed_elsewhere")(err) && (err as Error).message.includes(backup.path), why);
    assert.equal(fs.readFileSync(CURSOR, "utf8"), text);
  }
});

test("a backup with a server set to null, or to another value that is no object, is restored like any other", async () => {
  const text = JSON.stringify({ mcpServers: { off: null, odd: 5, list: [] } });
  writeCursor(text);
  now += 1000;
  await changes.apply("cursor", changes.plan("cursor", { action: "add", instance: "default" }).id);
  const [backup] = changes.backups("cursor");
  now += 1000;
  await changes.apply("cursor", changes.plan("cursor", { action: "restore", backupId: backup?.id }).id);
  assert.equal(fs.readFileSync(CURSOR, "utf8"), text);
});

test("Claude Code goes through its CLI: add-json with an argument array from $HOME, update = remove then add, remove; no file edit, no backup", async () => {
  fs.writeFileSync(CLAUDE, JSON.stringify({ numStartups: 1, mcpServers: { git: { command: "uvx" } } }));
  const entry = { type: "stdio", command: "npx", args: ARGS };
  const add = changes.plan("claude_code", { action: "add", instance: "default" });
  assert.deepEqual([add.backupPath, add.content], [null, null]);
  // a running session rewrites the rest of the file all the time: that does not void the plan
  fs.writeFileSync(CLAUDE, JSON.stringify({ numStartups: 2, mcpServers: { git: { command: "uvx" } } }));
  await changes.apply("claude_code", add.id);
  assert.deepEqual(servers(CLAUDE), { git: { command: "uvx" }, "zano-relay": entry });
  const call = JSON.parse(fs.readFileSync(CALLS, "utf8").trim()) as { a: string[]; cwd: string; home: string };
  assert.deepEqual(call.a, ["mcp", "add-json", "--scope", "user", "zano-relay", JSON.stringify(entry)]);
  assert.deepEqual([call.cwd, call.home], [fs.realpathSync(home), home]);

  fs.writeFileSync(CLAUDE, JSON.stringify({ mcpServers: { "zano-relay": { command: "npx", args: ["-y", "github:vinhmdev/zano-relay", "mcp"] } } }));
  assert.equal(appOf("claude_code").entries[0]?.status, "outdated");
  await changes.apply("claude_code", changes.plan("claude_code", { action: "update", instance: "default" }).id);
  assert.deepEqual(servers(CLAUDE), { "zano-relay": entry });

  const remove = changes.plan("claude_code", { action: "remove", instance: "default" });
  fs.writeFileSync(CLAUDE, JSON.stringify({ mcpServers: { "zano-relay": { command: "uvx" } } }));
  await assert.rejects(changes.apply("claude_code", remove.id), refusedAs("file_changed"), "our entry itself changed");
  fs.writeFileSync(CLAUDE, JSON.stringify({ mcpServers: { "zano-relay": entry } }));
  await changes.apply("claude_code", changes.plan("claude_code", { action: "remove", instance: "default" }).id);
  assert.deepEqual(servers(CLAUDE), {});
  assert.deepEqual(changes.backups("claude_code"), []);
});

test("Claude Code: a failing add puts the old entry back and says so; a header or private env never goes into an argument", async () => {
  const old = { type: "stdio", command: "npx", args: ["-y", "github:vinhmdev/zano-relay", "--old", "mcp"] };
  fs.writeFileSync(CLAUDE, JSON.stringify({ mcpServers: { "zano-relay": old } }));
  fs.writeFileSync(path.join(home, "refuse-add"), "");
  await assert.rejects(changes.apply("claude_code", changes.plan("claude_code", { action: "update", instance: "default" }).id), (err: unknown) => refusedAs("refused")(err) && /boom add.*Đã đặt lại mục cũ/.test((err as Error).message));
  assert.deepEqual(servers(CLAUDE), { "zano-relay": old });
  assert.equal(logLines().at(-1)?.is_verified, false);

  for (const entry of [{ type: "http", url: "http://127.0.0.1:8765/mcp", headers: { Authorization: `Bearer ${TOKEN}` } }, { ...old, env: { KEY: "v" } }]) {
    fs.writeFileSync(CLAUDE, JSON.stringify({ mcpServers: { "zano-relay": entry } }));
    assert.throws(() => changes.plan("claude_code", { action: "update", instance: "default" }), refusedAs("refused"));
  }
  fs.rmSync(CLAUDE);
  assert.throws(() => changes.plan("claude_code", { action: "add", instance: "default", transport: "http" }), refusedAs("refused"));
});

test("copy-only apps and apps that are not there are refused; VS Code keeps its comments; Antigravity gets serverUrl", async () => {
  for (const app of ["codex", "gemini_cli", "windsurf", "orca", "other"]) assert.throws(() => changes.plan(app, { action: "add", instance: "default" }), refusedAs("refused"), app);
  assert.throws(() => changes.plan("vscode", { action: "add", instance: "default" }), refusedAs("refused"), "not installed");
  assert.throws(() => changes.plan("cursor", { action: "add", instance: "nope" }), refusedAs("instance_unavailable"));
  installProgram("code");
  installProgram("agy");
  const vscode = path.join(home, "Library", "Application Support", "Code", "User", "mcp.json");
  fs.mkdirSync(path.dirname(vscode), { recursive: true });
  fs.writeFileSync(vscode, "{\n\t// mine\n\t\"servers\": {},\n}\n");
  await changes.apply("vscode", changes.plan("vscode", { action: "add", instance: "cong-viec" }).id);
  assert.equal(fs.readFileSync(vscode, "utf8"), "{\n\t// mine\n\t\"servers\": {\n\t\t\"zano-relay-cong-viec\": {\n\t\t\t\"type\": \"stdio\",\n\t\t\t\"command\": \"npx\",\n\t\t\t\"args\": [\"-y\", \"github:vinhmdev/zano-relay\", \"--instance\", \"cong-viec\", \"mcp\"]\n\t\t}\n\t},\n}\n");
  await changes.apply("antigravity", changes.plan("antigravity", { action: "add", instance: "default", transport: "http" }).id);
  assert.deepEqual(servers(path.join(home, ".gemini", "config", "mcp_config.json"))["zano-relay"], { serverUrl: "http://127.0.0.1:8765/mcp", headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.equal(appOf("antigravity").entries[0]?.status, "current");
});
