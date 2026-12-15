import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { UiModule } from "../../../../../../src/bootstrap/ui_module.ts";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { agentAppHome } from "../../../../../support/agent_app_fixture.ts";
import { FakeZaloClient } from "../../../../../support/zalo_client_fake.ts";

const { home, token, apps, deps } = agentAppHome();
const CURSOR = path.join(home, ".cursor", "mcp.json");
fs.mkdirSync(path.join(apps, "Cursor.app"));

interface Reply { status: number; body: string; json: Record<string, unknown> }

async function page() {
  const logs: string[] = [];
  const server = await UiModule.startServer({
    firstInstance: "default", startInstance: null, globals: {}, port: 0, log: LoggerAdapter.createLogger("debug", (l) => logs.push(l)), connect: async () => new FakeZaloClient(),
    launchdJobState: async () => ({ loaded: false, running: false, pid: null }), kickstart: async () => ({ code: 0 }), uiDir: path.join(home, "no-ui"), home, agentApps: deps(),
  });
  const bodies: string[] = [];
  const origin = `http://127.0.0.1:${server.port}`;
  const api = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> => {
    const payload = JSON.stringify(body ?? {});
    const all = { ...(method === "GET" ? {} : { origin, "sec-fetch-site": "same-origin", "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) }), ...headers };
    const { status, text } = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = http.request(`${origin}/api/v1/agent-apps${p}`, { method, headers: all }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      });
      req.on("error", reject);
      req.end(method === "GET" ? undefined : payload);
    });
    bodies.push(text);
    return { status, body: text, json: JSON.parse(text) as Record<string, unknown> };
  };
  return { api, logs, bodies, close: () => server.close() };
}
const codeOf = (r: Reply): unknown => (r.json.error as { code?: string } | undefined)?.code;

test("plan, apply, backups and restore over HTTP match the contract; no answer or log line holds the token", async () => {
  const s = await page();
  try {
    const plan = await s.api("POST", "/cursor/plans", { action: "add", instance: "default", transport: "http" });
    assert.equal(plan.status, 201, plan.body);
    assert.deepEqual(Object.keys(plan.json).sort(), ["action", "backup_path", "cli_command", "diff", "entry_name", "expires_at", "file_path", "file_sha256", "instance", "plan_id", "restart_note", "write_method"]);
    assert.deepEqual([plan.json.write_method, plan.json.cli_command, plan.json.entry_name], ["file_edit", null, "zano-relay"]);
    const done = await s.api("POST", `/cursor/plans/${String(plan.json.plan_id)}/apply`);
    assert.equal(done.status, 200, done.body);
    assert.equal(done.json.is_verified, true);
    const app = done.json.app as { entries: Array<{ status: string }> };
    assert.equal(app.entries[0]?.status, "current", "the answer carries the card's new state");
    assert.ok(fs.readFileSync(CURSOR, "utf8").includes(token));
    assert.equal(codeOf(await s.api("POST", `/cursor/plans/${String(plan.json.plan_id)}/apply`)), "plan_expired");

    const remove = await s.api("POST", "/cursor/plans", { action: "remove", instance: "default" });
    await s.api("POST", `/cursor/plans/${String(remove.json.plan_id)}/apply`);
    const backups = (await s.api("GET", "/cursor/backups")).json.items as Array<{ backup_id: string; path: string; created_at: number }>;
    assert.equal(backups.length, 1);
    const restore = await s.api("POST", "/cursor/plans", { action: "restore", backup_id: backups[0]?.backup_id });
    assert.deepEqual([restore.status, restore.json.instance, restore.json.entry_name], [201, null, null]);
    fs.appendFileSync(CURSOR, "\n");
    const stale = await s.api("POST", `/cursor/plans/${String(restore.json.plan_id)}/apply`);
    assert.deepEqual([stale.status, codeOf(stale)], [409, "file_changed"]);
    for (const text of [...s.bodies, ...s.logs]) assert.ok(!text.includes(token), text.slice(0, 200));
  } finally {
    await s.close();
  }
});

test("a request cannot carry a command, a path or content, and needs the page's own origin", async () => {
  const before = fs.readFileSync(CURSOR, "utf8");
  const s = await page();
  try {
    const add = { action: "add", instance: "default" };
    for (const extra of [{ command: "sh" }, { args: ["-c"] }, { file_path: "/etc/hosts" }, { content: "{}" }, { entry_name: "x" }, { transport: "sse" }, { instance: "../x" }, { action: "write" }, { action: "restore" }]) {
      const r = await s.api("POST", "/cursor/plans", { ...add, ...extra });
      assert.deepEqual([r.status, codeOf(r)], [422, "invalid_request"], JSON.stringify(extra));
    }
    assert.equal((await s.api("POST", "/cursor/plans", add, { origin: "http://evil.example" })).status, 403);
    assert.equal((await s.api("POST", "/nope/plans", add)).status, 404);
    assert.equal(codeOf(await s.api("POST", "/codex/plans", add)), "refused");
    assert.equal((await s.api("GET", "/cursor/plans")).status, 404);
    assert.equal((await s.api("POST", "/cursor/plans", { ...add, instance: "nope" })).status, 404);
    assert.equal(fs.readFileSync(CURSOR, "utf8"), before);
  } finally {
    await s.close();
  }
});

test("a file with mcpServers or our entry written twice is answered 409 unparseable_file in the owner's words, for every change, and stays as it is", async () => {
  const before = fs.readFileSync(CURSOR, "utf8");
  const s = await page();
  try {
    const ours = '"zano-relay": { "command": "npx", "args": ["-y", "github:vinhmdev/zano-relay", "--instance", "default", "mcp"] }';
    for (const text of [`{ "mcpServers": {}, "mcpServers": {} }`, `{ "mcpServers": { "a": {} }, "mcpServers": { ${ours} } }`, `{ "mcpServers": { ${ours}, ${ours} } }`]) {
      fs.writeFileSync(CURSOR, text);
      for (const action of ["add", "update", "remove"]) {
        const r = await s.api("POST", "/cursor/plans", { action, instance: "default" });
        assert.deepEqual([r.status, codeOf(r)], [409, "unparseable_file"], `${action} ${text}: ${r.body}`);
        assert.match((r.json.error as { message: string }).message, /ghi hai lần.*xoá phần thừa rồi thử lại/);
      }
      assert.equal(fs.readFileSync(CURSOR, "utf8"), text);
    }
  } finally {
    fs.writeFileSync(CURSOR, before);
    await s.close();
  }
});
