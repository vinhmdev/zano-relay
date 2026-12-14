/**
 * QA without Zalo: the real `daemon --http` command, wired to the fake Zalo client instead of zca-js.
 * No network, no QR, no Zalo account.
 *
 *   make qa-daemon                       # serve until Ctrl+C; prints the URL, token and client configs
 *   make qa-daemon ARGS=--self-test      # connect over HTTP, call a few tools, stop, print what happened
 *   make qa-daemon ARGS='--port 8799 --keep'
 *   make qa-daemon ARGS=--webhook                     # + a local webhook receiver that prints every POST
 *   make qa-daemon ARGS='--self-test --webhook'       # + checks a zalo.messages and a zalo.session_lost delivery
 *   make qa-daemon ARGS='--webhook-url http://127.0.0.1:9999/hook'   # your own local receiver instead
 *   make qa-daemon NAME=qa1 ARGS='--self-test --port 8801'            # as the named instance qa1 (ADR-0005)
 *   make qa-daemon NAME=qa2 ARGS='--self-test --port 8802'            # …side by side with qa2 in another terminal
 *
 * With a webhook, type commands (then Enter) while it runs: msg | group | self | burst | lost | kick | status | quit.
 * `lost` closes the fake listener with 3000: the daemon sends zalo.session_lost and stops. `kick` closes it with
 * 3003 KICKOUT_BY_WORKER and lets it reconnect: zalo.session_lost (listener_kicked) goes out, the daemon keeps
 * running, and the incident ends once the connection has stayed up listener.stable_seconds (60 s).
 *
 * - A fresh temp dir holds config.yaml and data/ (deleted on exit unless --keep), and is this process's HOME, so the
 *   instance checks (other instances' configs, launchd paths) never look at the owner's real setup.
 * - `--instance <name>`: run as that named instance; its data dir gets the instance marker (instance.json) first.
 * - The archive is seeded from tests/fixtures (contacts, a group, messages); a few more fixture
 *   messages arrive through the fake listener once the daemon is up.
 * - Sending is ON with dry_run: true and a two-entry allowlist: write tools validate, write
 *   send_attempts rows, and never call Zalo. Every Zalo read (sync_now, catch_up_messages) hits the fake client.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CliModule } from "../src/bootstrap/cli_module.ts";
import { InstanceConfig } from "../src/shared/config/instance_config.ts";
import { InstanceRegistryAdapter } from "../src/shared/config/instance_registry_adapter.ts";
import { DatabaseAdapter } from "../src/core/database/database_adapter.ts";
import { MigrationAdapter } from "../src/core/database/migration_adapter.ts";
import type { CliDeps } from "../src/shared/cli/cli_context_adapter.ts";
import { FRIEND_A, FRIEND_B, GROUP_ID, groupMsg, MSG, userMsg } from "../tests/fixtures/zalo_payload_fixture.ts";
import { seedArchive } from "../tests/support/mcp_fixture.ts";
import { startWebhookServer, type WebhookServer } from "../tests/support/webhook_server_fixture.ts";
import { FakeZaloClient } from "../tests/support/zalo_client_fake.ts";

const argv = process.argv.slice(2);
const selfTest = argv.includes("--self-test");
const keep = argv.includes("--keep");
const portAt = argv.indexOf("--port");
const port = portAt >= 0 ? Number(argv[portAt + 1]) : 8799;
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`--port phải là số 1024..65535, nhận ${String(argv[portAt + 1])}`);
const instanceAt = argv.indexOf("--instance");
const instance = instanceAt >= 0 ? argv[instanceAt + 1] ?? "" : "default";
const instanceProblem = InstanceConfig.nameProblem(instance);
if (instanceProblem) throw new Error(instanceProblem);
const urlAt = argv.indexOf("--webhook-url");
// QA only: a local test receiver. A real webhook URL is a secret and goes only into config.yaml, never on a command line.
const externalWebhook = urlAt >= 0 ? argv[urlAt + 1] ?? "" : null;
// prints each POST as it arrives: the body is exactly what the bot would get
const receiver: WebhookServer | null = argv.includes("--webhook") && externalWebhook === null
  ? await startWebhookServer(0, (r) => console.log(`\n<< webhook POST ${String(r.headers["x-zano-relay-event"])} ${r.raw}`))
  : null;
const webhookUrl = externalWebhook ?? receiver?.url ?? null;

const root = fs.mkdtempSync(path.join(os.tmpdir(), `zano-relay-qa-${instance}-`));
// hermetic: the instance registry reads ~/.config/zano-relay/instances and the default config; never the owner's
process.env.HOME = root;
for (const k of Object.keys(process.env)) if (k.startsWith("ZANO_RELAY_")) delete process.env[k];
const dataDir = path.join(root, "data");
const configFile = path.join(root, "config.yaml");
const token = randomBytes(32).toString("base64url");
const url = `http://127.0.0.1:${port}/mcp`;

fs.writeFileSync(configFile, `data_dir: ./data
send:
  enabled: true
  dry_run: true
  allowlist: ["Nguyễn Văn Đạt", "${GROUP_ID}"]
sync:
  enabled: true
http:
  enabled: true
  port: ${port}
  token: "${token}"
${webhookUrl ? `notify:\n  webhook_url: "${webhookUrl}"\n  debounce_seconds: 5\n` : ""}`, { mode: 0o600 });

fs.mkdirSync(dataDir, { mode: 0o700 });
// a named instance only accepts a data dir that is empty or carries its own marker: claim it before seeding
if (instance !== "default") InstanceRegistryAdapter.claimDataDir({ name: instance, isDefault: false }, dataDir);
const seedDb = DatabaseAdapter.openDatabase(path.join(dataDir, "zano-relay.db"));
MigrationAdapter.migrate(seedDb);
await seedArchive(seedDb);
seedDb.close();

const client = new FakeZaloClient();
const stopHandlers = new Set<(sig: string) => void>();
const deps: CliDeps = {
  connect: async () => client,
  loginQr: () => Promise.reject(new Error("QA: không có đăng nhập QR với client giả")),
  out: (t) => process.stdout.write(t.endsWith("\n") ? t : `${t}\n`),
  onSignal: (h) => {
    stopHandlers.add(h);
    return () => { stopHandlers.delete(h); };
  },
  exit: (code) => { process.exitCode = code; },
};
const stop = (sig: string) => { for (const h of [...stopHandlers]) h(sig); };
process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));

console.log(`# QA daemon (client Zalo giả) — instance: ${instance}, cổng ${port}, thư mục tạm: ${root}`);
const instanceArgs = instance === "default" ? [] : ["--instance", instance];
const daemon = CliModule.buildProgram(deps).parseAsync(["node", "zano-relay", ...instanceArgs, "--config", configFile, "daemon"]);
const daemonDone = daemon.then(() => undefined, () => undefined);

const deadline = Date.now() + 15_000;
for (;;) {
  const up = await fetch(url).then(() => true, () => false);
  if (up) break;
  if (Date.now() > deadline) throw new Error(`daemon không mở ${url} sau 15 s`);
  await new Promise((r) => setTimeout(r, 100));
}
for (const m of [MSG.photo(), MSG.file()]) client.listener.fire("message", m);

/** Incoming messages and session losses for the webhook, without Zalo. */
let seq = 0;
const nextId = () => String(8_900_000_000_000 + ++seq);
const incoming = {
  msg: () => client.listener.fire("message", userMsg(nextId(), { content: `QA tin ${seq}`, ts: String(Date.now()) })),
  group: () => client.listener.fire("message", groupMsg(nextId(), { uidFrom: FRIEND_B, content: `QA nhóm ${seq}`, ts: String(Date.now()) })),
  self: () => client.listener.fire("message", userMsg(nextId(), { uidFrom: "0", idTo: FRIEND_A, content: `QA của tôi ${seq}`, ts: String(Date.now()) })),
  burst: () => { for (let i = 0; i < 5; i++) incoming.msg(); },
  lost: () => client.listener.drop(3000),
  kick: () => client.listener.dropAndRetry(3003, "KICKOUT_BY_WORKER"),
};
const waitFor = async (what: string, ok: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`QA: hết ${ms / 1000}s chờ ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};
const webhookStatus = () => {
  const db = DatabaseAdapter.openDatabase(path.join(dataDir, "zano-relay.db"));
  try {
    return db.prepare("SELECT delivery_id, event, status, attempts, last_http_status, last_error FROM webhook_deliveries ORDER BY id").all();
  } finally {
    db.close();
  }
};

if (selfTest) {
  const mcp = new Client({ name: "qa-self-test", version: "1.0.0" });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const { tools } = await mcp.listTools();
  console.log(`\n$ tools/list → ${tools.length} công cụ`);
  for (const t of tools) {
    const a = t.annotations ?? {};
    console.log(`  ${t.name.padEnd(20)} readOnly=${String(a.readOnlyHint)} destructive=${String(a.destructiveHint)} idempotent=${String(a.idempotentHint)} openWorld=${String(a.openWorldHint)}`);
  }
  const show = async (name: string, args: Record<string, unknown>) => {
    const res = await mcp.callTool({ name, arguments: args });
    const text = (res.content as { type: string; text?: string }[]).map((c) => c.text ?? `[${c.type}]`).join("\n");
    console.log(`\n$ ${name} ${JSON.stringify(args)}${res.isError ? "  (isError)" : ""}\n${text.length > 600 ? `${text.slice(0, 600)}…` : text}`);
  };
  await show("list_conversations", { limit: 5 });
  await show("search_messages", { query: "da nang" });
  await show("sync_now", { scope: "contacts", wait_seconds: 20 });
  await show("get_sync_status", {});
  await show("send_message", { conversation: "Nguyễn Văn Đạt", text: "QA: tin chạy thử" });
  await show("send_message", { conversation: "Đội bóng", text: "hội thoại chưa đặt Cho phép" });
  await show("sync_from_phone", { since: "7d" });
  await mcp.close();
  if (webhookUrl) {
    console.log("\n# webhook: 3 tin 1-1 trong vài giây → 1 lần gọi zalo.messages sau 5 s im lặng");
    incoming.msg();
    incoming.msg();
    incoming.self(); // tin của chính mình: không báo (include_self: false)
    incoming.msg();
    if (receiver) await waitFor("zalo.messages", () => receiver.received.some((r) => r.body.event === "zalo.messages"), 15_000);
    console.log("# webhook: Zalo Web mở nơi khác (3000) → zalo.session_lost, daemon dừng");
    incoming.lost();
  } else {
    stop("self-test xong");
  }
} else {
  console.log(`
MCP HTTP:  ${url}
Token:     ${token}

Claude Code:  claude mcp add --transport http zalo-qa ${url} --header "Authorization: Bearer ${token}"
Thêm stdio (cùng DB, chỉ đọc + gửi chạy thử, không listener):
              node ${path.resolve("dist/cli.js")}${instance === "default" ? "" : ` --instance ${instance}`} --config ${configFile} mcp
Gửi đang BẬT ở chế độ dry_run (allowlist: "Nguyễn Văn Đạt", nhóm ${GROUP_ID}). Ctrl+C để dừng.`);
  if (webhookUrl) {
    console.log(`Webhook: ${receiver ? `bộ nhận cục bộ ${receiver.url.replace(/\/hooks\/.*$/, "/…")} (in từng POST)` : "URL QA đưa vào"}, gom tin 5 s.
Gõ rồi Enter: msg (tin 1-1) | group (tin nhóm) | self (tin của mình, không báo) | burst (5 tin) | lost (3000, dừng) | kick (3003, listener_kicked, tự phục hồi sau 60 s) | status | quit`);
    const rl = readline.createInterface({ input: process.stdin });
    rl.on("line", (line) => {
      const cmd = line.trim();
      if (cmd === "quit" || cmd === "q") stop("quit");
      else if (cmd === "status") {
        const rows = webhookStatus();
        console.log(rows.length === 0 ? "  (trống)" : rows.map((r) => `  ${JSON.stringify(r)}`).join("\n"));
      }
      else if (cmd in incoming) incoming[cmd as keyof typeof incoming]();
      else if (cmd) console.log(`? ${cmd}: msg | group | self | burst | lost | kick | status | quit`);
    });
    void daemonDone.then(() => rl.close());
  }
}

await daemon;
const db = DatabaseAdapter.openDatabase(path.join(dataDir, "zano-relay.db"));
const attempts = db.prepare("SELECT action, status, target_label, reason FROM send_attempts ORDER BY id").all();
const runs = db.prepare("SELECT command, status FROM sync_runs ORDER BY id").all();
db.close();
console.log(`\n# send_attempts\n${attempts.map((r) => `  ${JSON.stringify(r)}`).join("\n") || "  (trống)"}`);
console.log(`# sync_runs\n${runs.map((r) => `  ${JSON.stringify(r)}`).join("\n")}`);
console.log(`# lời gọi tới client giả: ${client.calls.length} (${[...new Set(client.calls.map((c) => c.method))].join(", ")})`);
if (webhookUrl) {
  console.log(`# webhook_deliveries\n${webhookStatus().map((r) => `  ${JSON.stringify(r)}`).join("\n") || "  (trống)"}`);
  if (receiver) {
    console.log(`# bộ nhận webhook đã nhận ${receiver.received.length} POST: ${receiver.received.map((r) => String(r.body.event)).join(", ")}`);
    await receiver.close();
    if (selfTest) {
      const events = receiver.received.map((r) => r.body.event);
      if (!events.includes("zalo.messages") || !events.includes("zalo.session_lost")) {
        console.error("QA self-test: thiếu zalo.messages hoặc zalo.session_lost");
        process.exitCode = 1;
      }
      // ADR-0005: every POST names its instance (body and header)
      if (!receiver.received.every((r) => r.body.instance === instance && r.headers["x-zano-relay-instance"] === instance)) {
        console.error(`QA self-test: có POST không mang instance "${instance}"`);
        process.exitCode = 1;
      }
    }
  }
}
if (keep) console.log(`\nGiữ lại: ${root}`);
else fs.rmSync(root, { recursive: true, force: true });
