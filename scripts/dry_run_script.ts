/**
 * Mock dry run: no network, no real Zalo account.
 *
 *   npm run build && npm run dry-run [-- --keep]
 *
 * 1. `sync --phone-sync` and `listen` run through the real CLI program (src/bootstrap/cli_module.ts)
 *    with the fake ZaloClient from tests/support injected in place of zca-js.
 * 2. The compiled binary `node dist/cli.js stats` then reads the resulting database.
 * 3. File modes of everything in the data dir are printed.
 * The temp dir is also this process's HOME (and its children's), and no ZANO_RELAY_* variable is passed on: the run
 * never reads the developer's config.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CliModule } from "../src/bootstrap/cli_module.ts";
import { PrivateFileAdapter } from "../src/core/filesystem/private_file_adapter.ts";
import type { CliDeps } from "../src/shared/cli/cli_context_adapter.ts";
import { SessionFileRepository } from "../src/domains/identity/session/adapters/session_file_repository.ts";
import { FRIEND_B, friendAdd, GROUP_ID, groupEvent, MSG, reaction, undo } from "../tests/fixtures/zalo_payload_fixture.ts";
import { FakeZaloClient } from "../tests/support/zalo_client_fake.ts";

const { buildProgram } = CliModule;
const { fileMode } = PrivateFileAdapter;
const { saveSession } = SessionFileRepository;

const keep = process.argv.includes("--keep");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "zano-relay-dryrun-"));
process.env.HOME = root;
for (const k of Object.keys(process.env)) if (k.startsWith("ZANO_RELAY_")) delete process.env[k];
const dataDir = path.join(root, "data");
const client = new FakeZaloClient();
let signal: ((sig: string) => void) | null = null;

const deps: CliDeps = {
  connect: async () => client,
  loginQr: async (paths) => {
    saveSession(paths.sessionFile, { imei: "dry-run-imei", userAgent: "dry-run", cookie: [], fake: true });
    return client;
  },
  out: (t) => process.stdout.write(t.endsWith("\n") ? t : `${t}\n`),
  onSignal: (h) => {
    signal = h;
    return () => { signal = null; };
  },
  // the dry run keeps going after `listen`; the real CLI exits here
  exit: (code) => { if (code !== 0) process.exitCode = code; },
  // the pacer still reserves its ≥1.5 s slots in SQLite; the dry run just does not sleep them out
  sleep: async () => {},
};

const run = (...args: string[]) => buildProgram(deps).parseAsync(["node", "zano-relay", "--data-dir", dataDir, ...args]);
const tick = () => new Promise<void>((r) => setImmediate(r));

console.log(`# data dir: ${dataDir}\n`);
console.log("$ zano-relay login   (fake QR login)");
await run("login");

console.log("\n$ zano-relay sync --phone-sync --since 30d   (fake client; shared pacer slots recorded, waits skipped)");
await run("sync", "--phone-sync", "--since", "30d");

console.log("\n$ zano-relay listen   (fake listener: 6 messages, 1 reaction, 1 undo, 2 events, then SIGTERM)");
const listening = run("listen");
await tick();
await tick();
const l = client.listener;
for (const m of [MSG.text(), MSG.selfText(), MSG.photo(), MSG.file(), MSG.reply(), MSG.groupText()]) l.fire("message", m);
l.fire("reaction", reaction("9100000000001", ["8000000000001"]));
l.fire("undo", undo("9200000000001", "8000000000002", "c8000000000002", "7001000000000000001", "7001000000000000101"));
l.fire("group_event", groupEvent("join", [{ id: FRIEND_B, dName: "Trần Thị Bích" }]));
l.fire("friend_event", friendAdd("7001000000000000777"));
(signal as ((sig: string) => void) | null)?.("SIGTERM");
await listening;

console.log("\n$ node dist/cli.js stats   (compiled binary)");
process.stdout.write(execFileSync(process.execPath, ["dist/cli.js", "--data-dir", dataDir, "stats"], { encoding: "utf8" }));

console.log(`\n$ node dist/cli.js search "da nang"`);
process.stdout.write(execFileSync(process.execPath, ["dist/cli.js", "--data-dir", dataDir, "search", "da", "nang"], { encoding: "utf8" }));

console.log(`\n$ node dist/cli.js export -c ${GROUP_ID} -f md --from 2026-11-30`);
process.stdout.write(execFileSync(process.execPath, ["dist/cli.js", "--data-dir", dataDir, "export", "-c", GROUP_ID, "-f", "md", "--from", "2026-11-30"], { encoding: "utf8" }).split("\n").slice(0, 12).join("\n") + "\n…\n");

console.log("\n# file modes");
console.log(`${fileMode(dataDir)}  ${dataDir}/`);
for (const f of fs.readdirSync(dataDir).sort()) console.log(`${fileMode(path.join(dataDir, f))}  ${f}`);

console.log(`\nAPI calls made to the fake client: ${client.calls.length} (${[...new Set(client.calls.map((c) => c.method))].join(", ")})`);
if (keep) console.log(`\nKept: ${dataDir}`);
else fs.rmSync(root, { recursive: true, force: true });
