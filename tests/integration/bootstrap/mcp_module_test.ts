import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { PNG } from "pngjs";
import { HttpConfigError, HttpPortInUseError, McpModule } from "../../../src/bootstrap/mcp_module.ts";
import { DatabaseAdapter } from "../../../src/core/database/database_adapter.ts";
import { MigrationAdapter } from "../../../src/core/database/migration_adapter.ts";
import { AppConfig, type ResolvedConfig } from "../../../src/shared/config/app_config.ts";
import { DiscardDraftUseCase } from "../../../src/domains/messaging/drafts/usecases/discard_draft_usecase.ts";
import { CloudThreadRepository } from "../../../src/domains/messaging/outbound/index.ts";
import { MessageMapper } from "../../../src/domains/messaging/messages/index.ts";
import { ListenerLeaseRepository } from "../../../src/domains/sync/listener_leases/index.ts";
import { SyncRunRepository } from "../../../src/domains/sync/sync_runs/index.ts";
import { IngestPayloadUseCase } from "../../../src/domains/sync/ingest/index.ts";
import { FRIEND_A, FRIEND_B, GROUP_ID, groupMsg, MSG, OWN_ID, phoneSync, STRANGER, T0, userMsg } from "../../fixtures/zalo_payload_fixture.ts";
import { count, memoryDb, one, tempDir } from "../../support/database_fixture.ts";
import { isolatedHome } from "../../support/home_fixture.ts";
import { callTool, connectInMemory, loadTestConfig, photoAt, SEND_ON, seedArchive, testContext } from "../../support/mcp_fixture.ts";
import { setPolicy } from "../../support/send_policy_fixture.ts";
import { localOnly, startMediaServer } from "../../support/media_server_fixture.ts";

isolatedHome();

/** Tools that only read the local archive: the whole tool list of `mcp --read-only`. */
const ARCHIVE_TOOLS = [
  "list_conversations", "get_messages", "search_messages", "get_message", "list_messages_in_range", "list_active_conversations", "list_contacts",
  "get_contact", "list_groups", "get_group_members", "get_stats", "get_sync_status", "get_archive_coverage", "list_attachments", "list_drafts",
];
const READ_TOOLS = [...ARCHIVE_TOOLS, "get_attachment", "download_media", "sync_now", "catch_up_messages", "sync_from_phone"];
/** Agent draft tools removed 14/12 (owner decision): a draft now comes only from send_message, and only the owner decides on it. */
const REMOVED_DRAFT_TOOLS = ["create_draft", "edit_draft", "discard_draft"];
const WRITE_TOOLS = ["send_message", "send_image", "send_file", "react_to_message", "undo_message", "mark_conversation_read"];

async function setup(yaml = "", extraMessages: Parameters<typeof seedArchive>[1] = [], over: Parameters<typeof testContext>[2] = {}) {
  const tmp = tempDir();
  const db = memoryDb();
  const accountId = await seedArchive(db, extraMessages);
  const config = loadTestConfig(tmp.dir, yaml);
  const t = testContext(db, config, over);
  const client = await connectInMemory(t.ctx);
  return { ...t, db, accountId, config, mcp: client, dir: tmp.dir, done: async () => { await client.close(); db.close(); tmp.cleanup(); } };
}

/** A group message from Lê Khách a minute ago: a group write may answer only a message of the last 24 h (in_response_to). */
const recentGroupMessage = () => groupMsg("8000000000198", { uidFrom: STRANGER, dName: "Lê Khách", content: "Tối nay mấy giờ họp?", ts: String(Date.now() - 60_000) });

/** A group message from a minute ago that tags the owner: the default group trigger (mention_only) lets agents answer it. */
const recentOwnerTag = () => groupMsg("8000000000197", {
  uidFrom: FRIEND_A, content: "@Chủ Tài Khoản tối nay về không?", ts: String(Date.now() - 60_000), mentions: [{ uid: OWN_ID, pos: 0, len: 14, type: 0 }],
});

/** Some fields of a tool result object, for one deepEqual. */
function pick(o: unknown, ...keys: string[]): Record<string, unknown> {
  return Object.fromEntries(keys.map((k) => [k, (o as Record<string, unknown>)[k]]));
}

/** Every file under `dir` (recursively) ending in one of `exts`. */
function filesUnder(dir: string, exts: string[]): string[] {
  return fs.readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((f) => path.join(dir, f)).filter((f) => exts.some((e) => f.endsWith(e)) && fs.statSync(f).isFile());
}

test("retired tool, field and type names are gone from code, scripts and docs (review round 2, important 3/4)", () => {
  // names replaced by the glossary vocabulary; `listener.catch_up` / `catch_up:` stay as the config key
  const retired = /(?<![\w.])(sync_status|mark_read|get_user_info|recall_message|listener_owner|include_deleted|exclude_deleted|isDeleted|deletedAt|includeDeleted|CatchUpCursor|GroupHistoryCursor|currentOwner|resolvePaths|catch_up(?!:))(?![\w])/;
  const quotedAction = /["'](react|mark_read)["']/;
  // the glossary maps synonyms on purpose; migrations are immutable history
  const files = [...filesUnder("src", [".ts"]), ...filesUnder("scripts", [".ts"]), ...filesUnder("docs", [".md", ".plist"]), "README.md", "Makefile"]
    .filter((f) => !f.endsWith(path.join("docs", "glossary.md")));
  const hits: string[] = [];
  for (const f of files) {
    fs.readFileSync(f, "utf8").split("\n").forEach((line, i) => {
      if (retired.test(line) || quotedAction.test(line)) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(hits, []);
  assert.ok(files.length > 100, `scanned ${files.length} files`);
});

describe("MCP tools (in-memory transport)", () => {
  test("default config: every tool is listed with annotations, the write tools too (write tools refuse while sending is off, ADR-0010); no agent draft tool", async () => {
    const s = await setup();
    try {
      const { tools } = await s.mcp.listTools();
      assert.deepEqual(tools.map((t) => t.name).sort(), [...READ_TOOLS, ...WRITE_TOOLS].sort());
      assert.deepEqual(tools.map((t) => t.name).filter((n) => REMOVED_DRAFT_TOOLS.includes(n)), []);
      // no tool reads or flips the send switch: only the owner does, on the config page or with the CLI (owner decision)
      assert.ok(!tools.some((t) => /send_setting|send_switch|config/.test(t.name)), tools.map((t) => t.name).join(", "));
      const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
      assert.equal(byName.list_conversations?.annotations?.readOnlyHint, true);
      // get_attachment downloads on demand (review plausible 6), so it is not read-only
      assert.equal(byName.get_attachment?.annotations?.readOnlyHint, false);
      assert.equal(byName.get_attachment?.annotations?.openWorldHint, true);
      assert.equal(byName.download_media?.annotations?.openWorldHint, true);
      assert.equal(byName.download_media?.annotations?.readOnlyHint, false);
      assert.equal(byName.sync_now?.annotations?.readOnlyHint, false);
      assert.equal(byName.sync_now?.annotations?.destructiveHint, false);
    } finally {
      await s.done();
    }
  });

  test("send.enabled lists the six write tools; undo_message says it recalls (thu hồi) your own message for everyone", async () => {
    const s = await setup(SEND_ON([]));
    try {
      const { tools } = await s.mcp.listTools();
      assert.deepEqual(tools.map((t) => t.name).sort(), [...READ_TOOLS, ...WRITE_TOOLS].sort());
      const undo = tools.find((t) => t.name === "undo_message");
      assert.match(undo?.description ?? "", /Recalls/);
      assert.match(undo?.description ?? "", /thu hồi/);
      assert.match(undo?.description ?? "", /YOUR OWN/);
      assert.match(undo?.description ?? "", /for everyone/);
      assert.equal(undo?.annotations?.destructiveHint, true);
      assert.equal(tools.find((t) => t.name === "send_message")?.annotations?.openWorldHint, true);
      // review plausible 3: message, contact and group text is untrusted data, in the server instructions and every send tool
      assert.match(s.mcp.getInstructions() ?? "", /untrusted/);
      for (const name of ["send_message", "send_image", "send_file"]) {
        assert.match(tools.find((t) => t.name === name)?.description ?? "", /untrusted third-party data/, name);
      }
    } finally {
      await s.done();
    }
  });

  test("QA D3: every input property of every tool (write tools included) has a description", async () => {
    const s = await setup(SEND_ON(["Nguyễn Văn Đạt"]));
    try {
      const { tools } = await s.mcp.listTools();
      const missing: string[] = [];
      for (const t of tools) {
        const props = (t.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
        for (const [name, schema] of Object.entries(props)) if (!schema.description?.trim()) missing.push(`${t.name}.${name}`);
      }
      assert.deepEqual(missing, []);
      assert.equal(tools.length, READ_TOOLS.length + WRITE_TOOLS.length);
    } finally {
      await s.done();
    }
  });

  test("names resolve without accents; ambiguity returns candidates; timestamps carry offset and epoch ms", async () => {
    const s = await setup();
    try {
      const msgs = await callTool(s.mcp, "get_messages", { conversation: "nguyen van dat" });
      assert.equal(msgs.isError, false);
      const conv = msgs.data.conversation as { name: string; thread_type: string };
      assert.equal(conv.name, "Nguyễn Văn Đạt");
      const list = msgs.data.messages as Array<{ text: string; sent_at: { iso: string; epoch_ms: number } }>;
      assert.ok(list.some((m) => m.text?.includes("Đà Nẵng")));
      const first = list[0];
      assert.ok(first);
      assert.match(first.sent_at.iso, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d$/);
      assert.equal(new Date(first.sent_at.iso).getTime(), first.sent_at.epoch_ms);

      // "nguyen" alone is a prefix of one contact only; add a second Nguyễn to make it ambiguous
      const ingest = new IngestPayloadUseCase(s.db, s.accountId);
      ingest.conversationFor("user", "7001000000000000777", "Nguyễn Văn Đức");
      const amb = await callTool(s.mcp, "get_contact", { contact: "nguyen van" });
      assert.equal(amb.isError, true);
      assert.equal(amb.data.ambiguous, true);
      assert.equal((amb.data.candidates as unknown[]).length, 2);
      const none = await callTool(s.mcp, "get_contact", { contact: "không ai cả" });
      assert.equal(none.data.not_found, true);
    } finally {
      await s.done();
    }
  });

  test("opaque cursors page through results; a tampered or foreign cursor is an error (QA D5); since ≥ until is rejected (QA D7)", async () => {
    const s = await setup();
    try {
      const p1 = await callTool(s.mcp, "list_conversations", { limit: 2 });
      const p2 = await callTool(s.mcp, "list_conversations", { limit: 2, cursor: p1.data.next_cursor });
      const ids = [...(p1.data.conversations as Array<{ conversation_id: number }>), ...(p2.data.conversations as Array<{ conversation_id: number }>)].map((c) => c.conversation_id);
      assert.equal(new Set(ids).size, 4);
      assert.match(String(p1.data.next_cursor), /^pz1\./);
      const bad = await callTool(s.mcp, "list_conversations", { cursor: "pz1.bm9wZQ" });
      assert.equal(bad.isError, true);
      // QA D5: a cursor belongs to one tool and one query; the page size may change between pages
      const c1 = await callTool(s.mcp, "list_contacts", { limit: 1 });
      assert.equal(typeof c1.data.next_cursor, "string");
      const c2 = await callTool(s.mcp, "list_contacts", { limit: 2, cursor: c1.data.next_cursor });
      assert.equal(c2.isError, false);
      const otherTool = await callTool(s.mcp, "list_groups", { cursor: c1.data.next_cursor });
      assert.equal(otherTool.isError, true);
      assert.match(String(otherTool.data.error), /thuộc lời gọi khác/);
      const otherQuery = await callTool(s.mcp, "list_contacts", { limit: 1, friends_only: true, cursor: c1.data.next_cursor });
      assert.equal(otherQuery.isError, true);
      const m1 = await callTool(s.mcp, "get_messages", { conversation: "nguyen van dat", limit: 1 });
      assert.equal(typeof m1.data.next_cursor, "string");
      const otherConv = await callTool(s.mcp, "get_messages", { conversation: "Gia đình 🏡", limit: 1, cursor: m1.data.next_cursor });
      assert.equal(otherConv.isError, true);
      // QA D7: an inverted or empty time window is rejected, not answered with "no messages"
      for (const [since, until] of [["2026-12-02", "2026-12-01"], ["2026-12-01", "2026-12-01"]]) {
        const win = await callTool(s.mcp, "get_messages", { conversation: "nguyen van dat", since, until });
        assert.equal(win.isError, true, `${since}..${until}`);
        assert.match(String(win.data.error), /since .* phải trước until/);
      }
      const search = await callTool(s.mcp, "search_messages", { query: "da nang" });
      assert.ok((search.data.results as unknown[]).length >= 1);
      const stats = await callTool(s.mcp, "get_stats");
      assert.equal(stats.isError, false);
    } finally {
      await s.done();
    }
  });

  test("the server instructions send agents to the read tools, never to the SQLite file", async () => {
    const s = await setup();
    try {
      const text = s.mcp.getInstructions() ?? "";
      assert.match(text, /never open or query the SQLite database file yourself/);
      for (const tool of ARCHIVE_TOOLS.filter((t) => t !== "get_stats")) assert.ok(text.includes(tool), `instructions name ${tool}`);
    } finally {
      await s.done();
    }
  });

  test("search_messages narrows by sender, thread type, conversation and [since, until); newest order; accents either way", async () => {
    let now = T0 + 3_600_000;
    const s = await setup("", [], { now: () => now });
    try {
      type Hit = { message_id: number; text: string; thread_type: string; sender: { zalo_uid: string; is_self: boolean }; sent_at: { epoch_ms: number } };
      const search = async (args: Record<string, unknown>) => {
        const r = await callTool(s.mcp, "search_messages", { query: "nhe", ...args });
        assert.equal(r.isError, false, JSON.stringify(r.data));
        return r.data.results as Hit[];
      };
      const all = await search({});
      assert.ok(all.length >= 3, JSON.stringify(all));
      // typed with or without accents, the same messages
      assert.deepEqual((await search({ query: "nhé" })).map((m) => m.message_id).sort(), all.map((m) => m.message_id).sort());
      const fromDat = await search({ sender: "nguyen van dat" });
      assert.ok(fromDat.length >= 1);
      assert.deepEqual(fromDat, all.filter((m) => m.sender.zalo_uid === FRIEND_A));
      const own = await search({ sender: OWN_ID, thread_type: "user" });
      assert.deepEqual(own.map((m) => m.text).sort(), ["Ok, cuối tuần nhé", "Đi chứ, đặt vé nhé"]);
      assert.ok(own.every((m) => m.sender.is_self));
      const groups = await search({ thread_type: "group" });
      assert.deepEqual(groups, all.filter((m) => m.thread_type === "group"));
      assert.deepEqual(await search({ conversation: "gia dinh" }), groups.filter((m) => m.text.includes("gia đình")));
      // conversation and thread_type together: a name is resolved within that thread type
      assert.deepEqual(await search({ conversation: "nguyen van dat", thread_type: "user" }), all.filter((m) => m.thread_type === "user"));
      const mismatch = await callTool(s.mcp, "search_messages", { query: "nhe", conversation: "gia dinh", thread_type: "user" });
      assert.equal(mismatch.data.not_found, true);
      const window = await search({ since: String(T0 + 480_000), until: String(T0 + 600_000) });
      assert.deepEqual(window.map((m) => m.text), ["Ok, cuối tuần nhé"]);
      const newest = await search({ order: "newest" });
      assert.deepEqual(newest.map((m) => m.sent_at.epoch_ms), [...newest.map((m) => m.sent_at.epoch_ms)].sort((a, b) => b - a));
      // the first page fixes the window (relative since, and until = now): a later clock and a newer match do not shift page 2
      const p1 = await callTool(s.mcp, "search_messages", { query: "nhe", since: "2h", order: "newest", limit: 1 });
      assert.equal((p1.data.results as Hit[])[0]?.message_id, newest[0]?.message_id);
      now += 3_600_000;
      new IngestPayloadUseCase(s.db, s.accountId).message(MessageMapper.fromZaloMessage(userMsg("8000000000555", { content: "Mai gặp nhé", ts: String(now - 60_000) }), "listen", OWN_ID));
      const p2 = await callTool(s.mcp, "search_messages", { query: "nhe", since: "2h", order: "newest", limit: 1, cursor: p1.data.next_cursor });
      assert.notDeepEqual((p1.data.results as Hit[])[0]?.message_id, (p2.data.results as Hit[])[0]?.message_id);
      assert.equal((p2.data.results as Hit[])[0]?.message_id, newest[1]?.message_id);
      // mistakes are errors with what to do next, not empty results
      const ingest = new IngestPayloadUseCase(s.db, s.accountId);
      ingest.conversationFor("user", "7001000000000000777", "Nguyễn Văn Đức");
      const amb = await callTool(s.mcp, "search_messages", { query: "nhe", sender: "nguyen van" });
      assert.equal(amb.data.ambiguous, true);
      assert.equal((amb.data.candidates as unknown[]).length, 2);
      assert.equal((await callTool(s.mcp, "search_messages", { query: "nhe", sender: "không ai cả" })).data.not_found, true);
      const inverted = await callTool(s.mcp, "search_messages", { query: "nhe", since: "2026-12-02", until: "2026-12-01" });
      assert.match(String(inverted.data.error), /since .* phải trước until/);
      assert.equal((await callTool(s.mcp, "search_messages", { query: "nhe", since: "hôm qua" })).isError, true);
      const future = await callTool(s.mcp, "search_messages", { query: "nhe", since: String(now + 60_000) });
      assert.match(String(future.data.error), /since .* phải trước until \(bây giờ\)/);
    } finally {
      await s.done();
    }
  });

  test("get_contact lists the contact's groups with their role; get_group_members has the description; list_contacts matches the Zalo name", async () => {
    const s = await setup();
    try {
      const dat = await callTool(s.mcp, "get_contact", { contact: "nguyen van dat" });
      assert.equal(dat.isError, false);
      assert.equal(dat.data.group_count, 1);
      assert.deepEqual((dat.data.groups as unknown[]).map((g) => pick(g, "name", "role", "is_member")), [{ name: "Gia đình 🏡", role: "admin", is_member: true }]);
      const bich = await callTool(s.mcp, "get_contact", { contact: "Trần Thị Bích" });
      assert.deepEqual((bich.data.groups as Array<{ name: string }>).map((g) => g.name), ["Đội bóng"]);
      const group = await callTool(s.mcp, "get_group_members", { group: "doi bong" });
      assert.equal((group.data.group as { description: string }).description, "Nhóm gia đình");
      s.db.prepare("UPDATE users SET display_name = 'Anh Đạt' WHERE zalo_uid = ?").run(FRIEND_A);
      const byZaloName = await callTool(s.mcp, "list_contacts", { query: "nguyen van dat" });
      assert.deepEqual((byZaloName.data.contacts as Array<{ name: string }>).map((c) => c.name), ["Anh Đạt"]);
      s.db.prepare("UPDATE users SET username = 'bich.tran' WHERE zalo_uid = ?").run(FRIEND_B);
      const byUsername = await callTool(s.mcp, "list_contacts", { query: "bich.tran" });
      assert.deepEqual((byUsername.data.contacts as Array<{ name: string }>).map((c) => c.name), ["Trần Thị Bích"]);
    } finally {
      await s.done();
    }
  });

  test("get_sync_status per conversation: stored messages per source with oldest/newest; group history checkpoint", async () => {
    const s = await setup();
    try {
      const one1 = await callTool(s.mcp, "get_sync_status", { conversation: "Nguyễn Văn Đạt" });
      const sources = one1.data.sources as Array<{ source: string; count: number }>;
      assert.deepEqual(sources.map((x) => x.source), ["listen"]);
      assert.ok(one1.data.note);
      const group = await callTool(s.mcp, "get_sync_status", { conversation: "Gia đình" });
      assert.deepEqual((group.data.sources as Array<{ source: string }>).map((x) => x.source).sort(), ["cloud_history", "listen"]);
      const gh = group.data.group_history as { status: string; older_history_complete: boolean };
      assert.equal(gh.status, "done");
      assert.equal(gh.older_history_complete, true);
      const all = await callTool(s.mcp, "get_sync_status");
      assert.equal((all.data.this_process as { owns_listener: boolean }).owns_listener, false);
      // review important 8: glossary names at the MCP boundary
      const account = (all.data.accounts as Array<Record<string, unknown>>)[0];
      assert.ok(account && "listener_lease" in account && "sync_states" in account, JSON.stringify(account));
      assert.ok(!("listener_owner" in account) && !("checkpoints" in account));
    } finally {
      await s.done();
    }
  });

  test("sync_now pulls over HTTP through the shared pacer; refused while another sync runs; sync_from_phone refused outside the daemon", async () => {
    const s = await setup();
    try {
      const contacts = await callTool(s.mcp, "sync_now", { scope: "contacts" });
      assert.equal(contacts.data.status, "done");
      assert.equal(contacts.data.friends, 2);
      assert.equal(s.client.count("getAllGroups"), 0);
      assert.equal(s.client.listener.started, 0, "never opens a listener");
      const group = await callTool(s.mcp, "sync_now", { scope: "conversation", conversation: "Đội bóng" });
      assert.equal(group.data.status, "done");
      const oneToOne = await callTool(s.mcp, "sync_now", { scope: "conversation", conversation: "Trần Thị Bích" });
      assert.equal(oneToOne.isError, true);

      new SyncRunRepository(s.db).startRun(s.accountId, "sync", process.pid);
      const busy = await callTool(s.mcp, "sync_now", { scope: "all" });
      assert.equal(busy.isError, true);
      assert.equal(busy.data.busy, true);

      const phone = await callTool(s.mcp, "sync_from_phone", {});
      assert.equal(phone.isError, true);
      assert.equal(phone.data.owns_listener, false);
      assert.equal(s.client.count("syncMessages"), 0);
    } finally {
      await s.done();
    }
  });
});

describe("MCP write tools: the send switch (send.enabled, re-read on every write, ADR-0010)", () => {
  test("sending off: every write tool refuses (send_message after resolving its target, since a send into Chỉ nháp still becomes a draft), says how the owner turns it on, is audited, and sends nothing", async () => {
    const s = await setup(SEND_ON(["Nguyễn Văn Đạt"]).replace("enabled: true", "enabled: false"));
    try {
      const calls: Array<[string, Record<string, unknown>]> = [
        ["send_message", { conversation: "Nguyễn Văn Đạt", text: "xin chào" }],
        ["send_image", { conversation: "Nguyễn Văn Đạt", path: "/nope.png" }],
        ["send_file", { conversation: "Nguyễn Văn Đạt", path: "/nope.pdf" }],
        ["react_to_message", { message: "1", reaction: "like" }],
        ["undo_message", { message: "1" }],
        ["mark_conversation_read", { conversation: "không tồn tại" }],
      ];
      for (const [name, args] of calls) {
        const r = await callTool(s.mcp, name, args);
        assert.equal(r.isError, true, name);
        assert.equal(r.data.status, "refused", name);
        const reason = String(r.data.reason);
        assert.match(reason, /Gửi tin qua Zalo đang tắt/, name);
        assert.match(reason, /Cho phép gửi tin qua Zalo/, name);
        // this server loaded its config.yaml by path, so the commands carry --config to edit that same file
        assert.ok(reason.includes(`(npx github:vinhmdev/zano-relay --config '${s.config.source.path}' web)`), name);
        assert.ok(reason.includes(`npx github:vinhmdev/zano-relay --config '${s.config.source.path}' config send on.`), name);
        assert.match(reason, /agent không được tự bật, không chạy lệnh bật, không sửa config\.yaml/, name);
        assert.match(reason, /Hãy dừng việc gửi và báo chủ tài khoản/, name);
      }
      assert.equal(count(s.db, "send_attempts", "status = 'refused'"), calls.length);
      assert.equal(count(s.db, "send_attempts", "status = 'refused' AND account_id IS NULL"), calls.length - 1, "all but send_message refuse before the lookup");
      assert.equal(s.client.calls.length, 0, "no Zalo call at all, not even a login");
      const st = await callTool(s.mcp, "get_sync_status");
      assert.equal("enabled" in (st.data.send as Record<string, unknown>), false, "no MCP tool reads the switch");
    } finally {
      await s.done();
    }
  });

  test("the owner's switch reaches a running server at its next call: on → it sends, off again → refused (no restart)", async () => {
    const s = await setup(SEND_ON(["Nguyễn Văn Đạt"]).replace("enabled: true", "enabled: false"));
    try {
      const file = s.config.source.path;
      const flip = (on: boolean): void => {
        fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/enabled: (true|false)/, `enabled: ${on}`));
      };
      assert.equal((await callTool(s.mcp, "send_message", { conversation: "Nguyễn Văn Đạt", text: "1" })).data.status, "refused");
      flip(true);
      const sent = await callTool(s.mcp, "send_message", { conversation: "Nguyễn Văn Đạt", text: "2" });
      assert.equal(sent.data.status, "sent", JSON.stringify(sent.data));
      assert.equal(s.client.count("sendMessage"), 1);
      flip(false);
      const again = await callTool(s.mcp, "send_message", { conversation: "Nguyễn Văn Đạt", text: "3" });
      assert.equal(again.data.status, "refused");
      assert.equal(s.client.count("sendMessage"), 1);
      // a config.yaml that cannot be read now (another user can read it) refuses: fail closed, nothing sent
      flip(true);
      fs.chmodSync(file, 0o644);
      const loose = await callTool(s.mcp, "send_message", { conversation: "Nguyễn Văn Đạt", text: "4" });
      assert.equal(loose.data.status, "refused");
      assert.match(String(loose.data.reason), /không đọc được file cấu hình/);
      assert.equal(s.client.count("sendMessage"), 1);
    } finally {
      await s.done();
    }
  });

  test("a write already waiting for its turn in the pacer when the owner turns sending off is refused, not sent", async () => {
    let flipOffWhileWaiting = (): void => {};
    const s = await setup(SEND_ON(["Nguyễn Văn Đạt"]), [], { sleep: async () => { flipOffWhileWaiting(); } });
    try {
      const file = s.config.source.path;
      assert.equal((await callTool(s.mcp, "send_message", { conversation: "Nguyễn Văn Đạt", text: "1" })).data.status, "sent");
      // the second write passes the first check, then waits ≥1.5 s for the shared pacer: the owner flips the switch then
      flipOffWhileWaiting = () => fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("enabled: true", "enabled: false"));
      const late = await callTool(s.mcp, "send_message", { conversation: "Nguyễn Văn Đạt", text: "2" });
      assert.equal(late.data.status, "refused", JSON.stringify(late.data));
      assert.match(String(late.data.reason), /Gửi tin qua Zalo đang tắt/);
      assert.equal(s.client.count("sendMessage"), 1, "the waiting write never reached Zalo");
      assert.equal(count(s.db, "send_attempts", "status = 'refused' AND account_id IS NOT NULL"), 1, "audited on its reserved row, not counted against the limits");
    } finally {
      await s.done();
    }
  });

  test("the refusal names the commands that edit the same file: --instance for a named instance, --config for a file given by path", async () => {
    const tmp = tempDir();
    const db = memoryDb();
    const reasonFor = async (config: ResolvedConfig): Promise<string> => {
      const client = await connectInMemory(testContext(db, config).ctx);
      try {
        return String((await callTool(client, "mark_conversation_read", { conversation: "Nguyễn Văn Đạt" })).data.reason);
      } finally {
        await client.close();
      }
    };
    try {
      await seedArchive(db);
      const where = { env: {}, home: tmp.dir, cwd: tmp.dir };
      const own = AppConfig.resolveInstance({ instance: "work" }, where).configFile;
      fs.mkdirSync(path.dirname(own), { recursive: true, mode: 0o700 });
      fs.writeFileSync(own, "send:\n  enabled: false\n", { mode: 0o600 });
      const named = await reasonFor(AppConfig.loadAppConfig({ instance: "work" }, where));
      assert.match(named, /lệnh npx github:vinhmdev\/zano-relay --instance work config send on\./);
      assert.match(named, /\(npx github:vinhmdev\/zano-relay --instance work web\)/);

      const given = path.join(tmp.dir, "elsewhere.yaml");
      fs.writeFileSync(given, "send:\n  enabled: false\n", { mode: 0o600 });
      const byPath = await reasonFor(AppConfig.loadAppConfig({ config: given, instance: "work" }, where));
      assert.ok(byPath.includes(`npx github:vinhmdev/zano-relay --instance work --config '${given}' config send on.`), byPath);
      assert.ok(byPath.includes(`(npx github:vinhmdev/zano-relay --instance work --config '${given}' web)`), byPath);
    } finally {
      db.close();
      tmp.cleanup();
    }
  });
});

describe("MCP write tools: send modes, dry run, limits, audit, pacing", () => {
  test("a draft_only conversation (the default) → send_message is saved as a draft and succeeds; nothing sent; other writes refused", async () => {
    const s = await setup(SEND_ON(["Nguyễn Văn Đạt"]));
    try {
      const r = await callTool(s.mcp, "send_message", { conversation: "Trần Thị Bích", text: "xin chào" });
      assert.equal(r.isError, false, JSON.stringify(r.data));
      assert.equal(r.data.status, "drafted");
      assert.match(String(r.data.note), /lưu thành nháp, chưa gửi/);
      assert.equal(typeof r.data.draft_id, "number");
      assert.equal(s.client.count("sendMessage"), 0);
      assert.equal(count(s.db, "send_attempts", "action = 'send_message'"), 0, "a draft is not a send attempt");
      assert.deepEqual({ ...one<Record<string, unknown>>(s.db, "SELECT status, text, created_via, client_label FROM drafts WHERE id = ?", Number(r.data.draft_id)) },
        { status: "pending", text: "xin chào", created_via: "send_message", client_label: "test-agent" });
      const drafts = await callTool(s.mcp, "list_drafts");
      assert.deepEqual((drafts.data.drafts as Array<{ draft_id: number }>).map((d) => d.draft_id), [Number(r.data.draft_id)]);
      // react, recall and mark-read are not drafts: refused in draft_only with their own words
      const react = await callTool(s.mcp, "react_to_message", { message: "8000000000001", reaction: "heart" });
      assert.equal(react.data.status, "sent", "Nguyễn Văn Đạt came from the allowlist: Cho phép");
      const read = await callTool(s.mcp, "mark_conversation_read", { conversation: "Trần Thị Bích" });
      assert.match(String(read.data.reason), /nháp chỉ có chữ, nên agent không đánh dấu đã đọc được/);
      // an unresolvable target is audited too
      await callTool(s.mcp, "send_message", { conversation: "không tồn tại", text: "x" });
      assert.equal(count(s.db, "send_attempts", "status = 'refused' AND account_id IS NULL"), 1);
      // the allowlist was imported once as Cho phép rows; get_sync_status lists neither it nor the modes (the owner's)
      assert.deepEqual(s.db.prepare("SELECT zalo_thread_id, mode, updated_by FROM conversation_policies").all().map((r) => ({ ...r })),
        [{ zalo_thread_id: FRIEND_A, mode: "auto_send", updated_by: "import" }]);
      const st = await callTool(s.mcp, "get_sync_status");
      assert.equal((st.data.send as { send_modes?: unknown }).send_modes, undefined);
      assert.equal((st.data.send as { allowlist?: unknown }).allowlist, undefined);
      const list = await callTool(s.mcp, "list_conversations");
      assert.ok((list.data.conversations as Array<Record<string, unknown>>).every((c) => !("send_mode" in c) && !("group_trigger" in c)), "no tool reads the modes");
    } finally {
      await s.done();
    }
  });

  test("dry_run (per call, or forced by the config) previews and audits without sending", async () => {
    const s = await setup(SEND_ON(["Nguyễn Văn Đạt"]));
    try {
      const r = await callTool(s.mcp, "send_message", { conversation: "nguyen van dat", text: "thử", dry_run: true });
      assert.equal(r.data.status, "dry_run");
      assert.deepEqual((r.data.preview as { text: string }).text, "thử");
      assert.equal(s.client.count("sendMessage"), 0);
    } finally {
      await s.done();
    }
    const forced = await setup(SEND_ON(["Nguyễn Văn Đạt"]).replace("dry_run: false", "dry_run: true"));
    try {
      const r = await callTool(forced.mcp, "send_message", { conversation: "nguyen van dat", text: "thật?", dry_run: false });
      assert.equal(r.data.status, "dry_run");
      assert.equal(forced.client.count("sendMessage"), 0);
      assert.equal(count(forced.db, "send_attempts", "status = 'dry_run'"), 1);
    } finally {
      await forced.done();
    }
  });

  test("rate limit per minute across calls; every Zalo call waits on the shared ≥1.5 s pacer", async () => {
    const s = await setup(SEND_ON(["Nguyễn Văn Đạt"]));
    try {
      const statuses: string[] = [];
      for (let i = 0; i < 4; i++) statuses.push(String((await callTool(s.mcp, "send_message", { conversation: "nguyen van dat", text: `tin ${i}` })).data.status));
      assert.deepEqual(statuses, ["sent", "sent", "sent", "refused"]);
      assert.equal(s.client.count("sendMessage"), 3);
      assert.match(String(one<{ reason: string }>(s.db, "SELECT reason FROM send_attempts WHERE status = 'refused'").reason), /rate_limited/);
      // the fake sleep returns at once, so reserved slots pile up 1.5 s apart: ~1500 then ~3000 ms
      assert.equal(s.delays.length, 2, "the 2nd and 3rd send waited for their slot");
      // the pacer sleeps 1 ms past each slot, so an early timer never shortens the gap (QA df55bfe #7)
      s.delays.forEach((d, i) => assert.ok(d > 1500 * (i + 1) - 200 && d <= 1500 * (i + 1) + 1, `delay ${d}`));
      assert.equal(count(s.db, "send_attempts", "status = 'sent' AND finished_at IS NOT NULL AND result_msg_id IS NOT NULL"), 3);
    } finally {
      await s.done();
    }
  });

  test("a failed login is audited as failed", async () => {
    const s = await setup(SEND_ON(["Nguyễn Văn Đạt"]), [], { connect: () => Promise.reject(new Error("no session")) });
    try {
      const r = await callTool(s.mcp, "send_message", { conversation: "nguyen van dat", text: "x" });
      assert.equal(r.data.status, "failed");
      assert.equal(count(s.db, "send_attempts", "status = 'failed' AND reason = 'no session'"), 1);
    } finally {
      await s.done();
    }
  });

  test("sent message is stored as 'sent'; the listener echo merges into the same row; then it can be recalled", async () => {
    const s = await setup(SEND_ON(["Nguyễn Văn Đạt"]));
    try {
      const sent = await callTool(s.mcp, "send_message", { conversation: "nguyen van dat", text: "Hẹn 7h nhé", quote: "8000000000001" });
      assert.equal(sent.data.status, "sent");
      const msgId = String(sent.data.zalo_msg_id);
      const quoteArg = (s.client.calls.find((c) => c.method === "sendMessage")?.args[0] as { quote?: { msgId: string } }).quote;
      assert.equal(quoteArg?.msgId, "8000000000001");
      const row = one<{ id: number; source: string; cli_msg_id: string | null; is_self: number }>(s.db, "SELECT id, source, cli_msg_id, is_self FROM messages WHERE msg_id = ?", msgId);
      assert.equal(row.source, "sent");
      assert.equal(row.is_self, 1);
      assert.equal(row.cli_msg_id, null);
      assert.equal(sent.data.message_id, row.id);

      // without cliMsgId (only the echo brings it) the recall is refused, not guessed
      const early = await callTool(s.mcp, "undo_message", { message: String(row.id) });
      assert.equal(early.data.status, "refused");
      assert.match(String(early.data.reason), /cliMsgId/);

      // the listener's copy of our own message (selfListen) arrives with the same msgId
      const echo = userMsg(msgId, { uidFrom: "0", idTo: FRIEND_A, dName: "Chủ Tài Khoản", content: "Hẹn 7h nhé", cliMsgId: "1765000000123", ts: String(T0 + 2_000_000) });
      new IngestPayloadUseCase(s.db, s.accountId).message(MessageMapper.fromZaloMessage(echo, "listen", OWN_ID));
      assert.equal(count(s.db, "messages", "msg_id = ?", msgId), 1, "stored once");
      const merged = one<{ id: number; source: string; content_source: string; cli_msg_id: string }>(s.db, "SELECT id, source, content_source, cli_msg_id FROM messages WHERE msg_id = ?", msgId);
      assert.equal(merged.id, row.id);
      assert.equal(merged.content_source, "listen");
      assert.equal(merged.cli_msg_id, "1765000000123");
      assert.equal(count(s.db, "message_events", "event_type = 'edit'"), 0, "not counted as an edit");

      const undo = await callTool(s.mcp, "undo_message", { message: String(row.id) });
      assert.equal(undo.data.status, "sent");
      assert.deepEqual(s.client.calls.find((c) => c.method === "undo")?.args[0], { msgId, cliMsgId: "1765000000123" });
      assert.equal(one<{ is_deleted: number }>(s.db, "SELECT is_deleted FROM messages WHERE id = ?", row.id).is_deleted, 1);

      const notMine = await callTool(s.mcp, "undo_message", { message: "8000000000001" });
      assert.equal(notMine.data.status, "refused");
      assert.match(String(notMine.data.reason), /chính tài khoản/);
    } finally {
      await s.done();
    }
  });

  test("react_to_message, mark_conversation_read and group mentions use the stored payloads", async () => {
    const s = await setup(SEND_ON(["Nguyễn Văn Đạt", "Gia đình 🏡"]), [recentGroupMessage(), recentOwnerTag()]);
    try {
      const r = await callTool(s.mcp, "react_to_message", { message: "8000000000001", reaction: "heart" });
      assert.equal(r.data.status, "sent");
      assert.deepEqual(s.client.calls.find((c) => c.method === "addReaction")?.args.slice(0, 2), ["/-heart", { msgId: "8000000000001", cliMsgId: "c8000000000001" }]);
      const read = await callTool(s.mcp, "mark_conversation_read", { conversation: "nguyen van dat" });
      assert.equal(read.data.status, "sent");
      const seen = (s.client.calls.find((c) => c.method === "sendSeenEvent")?.args[0] as Array<{ msgId: string; idTo: string }>)[0];
      assert.equal(seen?.msgId, "8000000000001");
      // a group send answers a message (in_response_to) that tags the owner
      const mention = await callTool(s.mcp, "send_message", { conversation: "Gia đình 🏡", text: "@Lê Khách tối nay 7h", mentions: ["Lê Khách"], in_response_to: "8000000000197" });
      assert.equal(mention.data.status, "sent", String(mention.data.reason));
      const content = s.client.calls.filter((c) => c.method === "sendMessage").at(-1)?.args[0] as { mentions: Array<{ pos: number; len: number }> };
      assert.deepEqual(content.mentions, [{ uid: "7001000000000000909", pos: 0, len: "@Lê Khách".length }]);
      // owner answer 5: an answer to a group message that does not tag the owner becomes a draft, even in Cho phép
      const untagged = await callTool(s.mcp, "send_message", { conversation: "Gia đình 🏡", text: "7h nhé", in_response_to: "8000000000198" });
      assert.equal(untagged.data.status, "drafted", JSON.stringify(untagged.data));
      assert.equal(one<{ trigger_kind: string }>(s.db, "SELECT trigger_kind FROM drafts WHERE id = ?", Number(untagged.data.draft_id)).trigger_kind, "needs_answer");
      const badMention = await callTool(s.mcp, "send_message", { conversation: "Gia đình 🏡", text: "không có tag", mentions: ["Lê Khách"], in_response_to: "8000000000197" });
      assert.equal(badMention.data.status, "refused");
    } finally {
      await s.done();
    }
  });

  test("send_image only from upload_dirs (symlinks resolved), checks bytes; send_file needs the listener lease holder", async () => {
    const tmp = tempDir();
    const uploads = path.join(tmp.dir, "uploads");
    fs.mkdirSync(uploads);
    const png = PNG.sync.write(new PNG({ width: 4, height: 3 }));
    fs.writeFileSync(path.join(uploads, "a.png"), png);
    fs.writeFileSync(path.join(uploads, "fake.png"), "not an image");
    fs.writeFileSync(path.join(uploads, "report.pdf"), "%PDF-1.7 test");
    fs.writeFileSync(path.join(tmp.dir, "secret.png"), png);
    fs.symlinkSync(path.join(tmp.dir, "secret.png"), path.join(uploads, "link.png"));
    const yaml = SEND_ON(["Nguyễn Văn Đạt"], `  upload_dirs: [${JSON.stringify(uploads)}]\n`).replace("per_minute: 3", "per_minute: 10");
    let owned = false;
    let ready = false;
    const s = await setup(yaml, [], { listener: { ownedHere: () => owned, ready: () => ready, requestCatchUp: () => false }, uploadTimeoutMs: 50 });
    try {
      const ok = await callTool(s.mcp, "send_image", { conversation: "nguyen van dat", path: path.join(uploads, "a.png"), caption: "ảnh" });
      assert.equal(ok.data.status, "sent");
      const att = (s.client.calls.find((c) => c.method === "sendMessage")?.args[0] as { attachments: Array<{ filename: string; metadata: unknown }> }).attachments[0];
      assert.deepEqual(att?.metadata, { totalSize: png.length, width: 4, height: 3 });
      assert.equal(att?.filename, `${createHash("sha256").update(png).digest("hex").slice(0, 16)}.png`);
      for (const [p, why] of [[path.join(uploads, "link.png"), /upload_dirs/], [path.join(tmp.dir, "secret.png"), /upload_dirs/], [path.join(uploads, "fake.png"), /JPEG, PNG/], [path.join(uploads, "../uploads/../secret.png"), /upload_dirs/]] as const) {
        const r = await callTool(s.mcp, "send_image", { conversation: "nguyen van dat", path: p });
        assert.equal(r.data.status, "refused", p);
        assert.match(String(r.data.reason), why);
      }
      const stdio = await callTool(s.mcp, "send_file", { conversation: "nguyen van dat", path: path.join(uploads, "report.pdf") });
      assert.equal(stdio.data.status, "refused");
      assert.match(String(stdio.data.reason), /daemon/);
      // what an npx user can do (turn on the daemon's HTTP, restart it, connect over HTTP), never a make target
      assert.match(String(stdio.data.reason), /Bật http\.enabled trong config\.yaml, khởi động lại tiến trình nghe tin nền, rồi cho agent gọi MCP qua HTTP thay vì stdio/);
      assert.doesNotMatch(String(stdio.data.reason), /\bmake\b/);
      owned = true;
      // owner but the websocket is down (reconnecting): refused, never a hang (review important 2)
      const down = await callTool(s.mcp, "send_file", { conversation: "nguyen van dat", path: path.join(uploads, "report.pdf") });
      assert.equal(down.data.status, "refused");
      assert.match(String(down.data.reason), /listener/);
      ready = true;
      const daemon = await callTool(s.mcp, "send_file", { conversation: "nguyen van dat", path: path.join(uploads, "report.pdf") });
      assert.equal(daemon.data.status, "sent");
      // the upload confirmation never arrives: failed after the timeout, saying it may have been sent
      let release = (): void => {};
      s.client.sendGate = new Promise<void>((r) => { release = r; });
      const hung = await callTool(s.mcp, "send_file", { conversation: "nguyen van dat", path: path.join(uploads, "report.pdf") });
      release();
      s.client.sendGate = null;
      assert.equal(hung.data.status, "failed");
      assert.match(String(hung.data.reason), /may have been sent/);
      assert.equal(count(s.db, "send_attempts", "action = 'send_file' AND status = 'failed'"), 1);
      const audit = one<{ request_json: string }>(s.db, "SELECT request_json FROM send_attempts WHERE action = 'send_image' AND status = 'sent'");
      assert.ok(!audit.request_json.includes("iVBOR"), "file bytes are never stored in the audit");
    } finally {
      await s.done();
      tmp.cleanup();
    }
  });

  test("a GIF goes through send_image with its size and no listener; mentions match whole names, repeats in order; another account is refused and not counted", async () => {
    const tmp = tempDir();
    const uploads = path.join(tmp.dir, "uploads");
    fs.mkdirSync(uploads);
    // 1×1 GIF89a
    fs.writeFileSync(path.join(uploads, "a.gif"), Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"));
    const yaml = SEND_ON(["Nguyễn Văn Đạt", "Gia đình 🏡"], `  upload_dirs: [${JSON.stringify(uploads)}]\n`).replace("per_minute: 3", "per_minute: 2");
    const s = await setup(yaml, [recentGroupMessage(), recentOwnerTag()]);
    try {
      // review plausible 5: no listener needed, dimensions probed
      const gif = await callTool(s.mcp, "send_image", { conversation: "nguyen van dat", path: path.join(uploads, "a.gif") });
      assert.equal(gif.data.status, "sent", String(gif.data.reason));
      const att = (s.client.calls.find((c) => c.method === "sendMessage")?.args[0] as { attachments: Array<{ filename: string; metadata: { width: number; height: number } }> }).attachments[0];
      assert.match(String(att?.filename), /\.gif$/);
      assert.equal(att?.metadata.width, 1);
      assert.equal(att?.metadata.height, 1);
      assert.equal(one<{ kind: string }>(s.db, "SELECT kind FROM messages WHERE source = 'sent' ORDER BY id DESC LIMIT 1").kind, "gif");

      // review important 3 nit: a different logged-in account is refused before anything is sent, and the
      // refused row does not use up the per-minute slot
      const real = s.client.ownId;
      (s.client as { ownId: string }).ownId = "7999999999999999999";
      const wrong = await callTool(s.mcp, "send_message", { conversation: "Gia đình 🏡", text: "x", in_response_to: "8000000000197" });
      (s.client as { ownId: string }).ownId = real;
      assert.equal(wrong.data.status, "refused");
      assert.match(String(wrong.data.reason), /tài khoản Zalo khác/);

      // mention boundary: "@Lê Khácha" is not the name "Lê Khách"; the same name twice tags both places
      const text = "@Lê Khácha ơi, @Lê Khách và @Lê Khách";
      const m = await callTool(s.mcp, "send_message", { conversation: "Gia đình 🏡", text, mentions: ["Lê Khách", "Lê Khách"], in_response_to: "8000000000197" });
      assert.equal(m.data.status, "sent", String(m.data.reason));
      const content = s.client.calls.filter((c) => c.method === "sendMessage").at(-1)?.args[0] as { mentions: Array<{ pos: number; len: number }> };
      const first = text.indexOf("@Lê Khách ");
      assert.deepEqual(content.mentions.map((x) => x.pos), [first, text.lastIndexOf("@Lê Khách")]);
      const only = await callTool(s.mcp, "send_message", { conversation: "Gia đình 🏡", text: "@Lê Khácha thôi", mentions: ["Lê Khách"], in_response_to: "8000000000197" });
      assert.equal(only.data.status, "refused");
    } finally {
      await s.done();
      tmp.cleanup();
    }
  });
});

describe("send modes in the MCP tools (ADR-0007 §6, owner answer 7)", () => {
  test("Ẩn khỏi agent: every read tool, search, range, stats and list treats the conversation as missing; writes are refused as not found; contacts stay", async () => {
    const s = await setup(SEND_ON(["Gia đình 🏡"]), [recentOwnerTag(), recentGroupMessage()]);
    try {
      // a draft made before the owner hid the group (the imported group answers untagged messages only as drafts): no longer listed to agents
      const before = await callTool(s.mcp, "send_message", { conversation: "Gia đình 🏡", text: "dạ", in_response_to: "8000000000198" });
      assert.equal(before.data.status, "drafted", JSON.stringify(before.data));
      const leaks = (r: { data: Record<string, unknown> }): boolean => JSON.stringify(r.data).includes(GROUP_ID) || JSON.stringify(r.data).includes("Gia đình");
      // before hiding: a member's get_contact lists the group, and get_sync_status has its history state
      s.db.prepare("INSERT OR REPLACE INTO sync_state (account_id, scope, status, items_done, updated_at) VALUES (?, ?, 'done', 3, ?)").run(s.accountId, `group_history:${GROUP_ID}`, Date.now());
      assert.equal(leaks(await callTool(s.mcp, "get_contact", { contact: FRIEND_A })), true, "the member's groups include it before");
      assert.equal(leaks(await callTool(s.mcp, "get_sync_status", {})), true, "its sync state shows before");
      setPolicy(s.db, GROUP_ID, { isHiddenFromMcp: true });
      const reads: Array<[string, Record<string, unknown>]> = [
        ["list_conversations", {}], ["search_messages", { query: "họp" }], ["search_messages", { query: "vâng" }], ["list_groups", {}],
        ["list_messages_in_range", { since: "2026-11-30" }], ["list_active_conversations", { since: "2026-11-30" }], ["get_stats", {}],
        ["list_attachments", {}], ["list_drafts", {}], ["list_drafts", { view: "closed" }],
        ["get_contact", { contact: FRIEND_A }], ["get_sync_status", {}],
      ];
      for (const [tool, args] of reads) {
        const r = await callTool(s.mcp, tool, args);
        assert.equal(r.isError, false, `${tool}: ${JSON.stringify(r.data)}`);
        assert.equal(leaks(r), false, `${tool} must not show the hidden group: ${JSON.stringify(r.data)}`);
      }
      for (const [tool, args] of [
        ["get_messages", { conversation: "Gia đình 🏡" }], ["get_messages", { conversation: GROUP_ID }], ["get_message", { message: "8000000000101" }],
        ["get_group_members", { group: "Gia đình 🏡" }], ["list_attachments", { conversation: "Gia đình 🏡" }],
      ] as const) {
        const r = await callTool(s.mcp, tool, args);
        assert.equal(r.isError, true, `${tool} ${JSON.stringify(args)}`);
        assert.equal(leaks({ data: { error: String(r.data.error).replace(/"Gia đình 🏡"|4001000000000000501/g, "") } }), false);
      }
      const send = await callTool(s.mcp, "send_message", { conversation: "Gia đình 🏡", text: "x", in_response_to: "8000000000197" });
      assert.deepEqual(send.data, { error: "Không tìm thấy hội thoại \"Gia đình 🏡\"", not_found: true }, "the same answer as a conversation that does not exist");
      assert.equal(count(s.db, "send_attempts", "status = 'refused' AND account_id IS NULL AND action = 'send_message'"), 1, "audited like an unknown target");
      assert.equal(s.client.count("sendMessage"), 0);
      // contacts are people, not conversations: still listed (ADR-0007 §6 as built)
      const contacts = await callTool(s.mcp, "list_contacts", {});
      assert.ok(JSON.stringify(contacts.data).includes("Lê Khách"));
      // shown again once the owner unhides it
      setPolicy(s.db, GROUP_ID, { isHiddenFromMcp: false });
      const list = await callTool(s.mcp, "list_conversations", {});
      assert.ok((list.data.conversations as Array<{ zalo_thread_id: string }>).some((c) => c.zalo_thread_id === GROUP_ID));
    } finally {
      await s.done();
    }
  });

  test("the linked \"Cloud của tôi\" is hidden from list_conversations, search_messages and get_messages like Ẩn khỏi agent, and send_message to it is refused", async () => {
    const CLOUD = "9001000000000000777";
    const s = await setup(SEND_ON([]), [userMsg("8000000000501", { uidFrom: "0", idTo: CLOUD, content: "Nháp K7M · Chat với \"Lan\"", ts: String(Date.now() - 60_000) })]);
    try {
      const shows = async (): Promise<boolean> => JSON.stringify((await callTool(s.mcp, "list_conversations", {})).data).includes(CLOUD);
      assert.equal(await shows(), true, "listed before the link");
      new CloudThreadRepository(s.db).link(s.accountId, CLOUD, null, Date.now());
      assert.equal(await shows(), false);
      for (const [tool, args] of [["search_messages", { query: "Nháp K7M" }], ["get_messages", { conversation: CLOUD }]] as const) {
        assert.doesNotMatch(JSON.stringify((await callTool(s.mcp, tool, args)).data), /Nháp K7M ·/, tool);
      }
      const send = await callTool(s.mcp, "send_message", { conversation: CLOUD, text: "ok" });
      assert.equal(send.isError, true, JSON.stringify(send.data));
      assert.equal(count(s.db, "drafts"), 0, "no draft for the Cloud thread");
    } finally {
      await s.done();
    }
  });

  test("the account behind the linked \"Cloud của tôi\" is missing from get_contact, list_contacts and the sender filter", async () => {
    const s = await setup(SEND_ON([]), []);
    try {
      // a known contact stands in for the Cloud account (zCloud) here
      assert.equal((await callTool(s.mcp, "get_contact", { contact: FRIEND_B })).isError, false, "known before the link");
      new CloudThreadRepository(s.db).link(s.accountId, FRIEND_B, null, Date.now());
      assert.equal((await callTool(s.mcp, "get_contact", { contact: FRIEND_B })).isError, true);
      assert.doesNotMatch(JSON.stringify((await callTool(s.mcp, "list_contacts", { limit: 200 })).data), new RegExp(FRIEND_B));
      assert.equal((await callTool(s.mcp, "search_messages", { query: "a", sender: FRIEND_B })).isError, true);
      assert.equal((await callTool(s.mcp, "get_contact", { contact: FRIEND_A })).isError, false, "other contacts still answer");
    } finally {
      await s.done();
    }
  });

  test("Chặn: agents still read, but send, react and mark read are refused, and no draft is made", async () => {
    const s = await setup(SEND_ON(["Nguyễn Văn Đạt"]), [userMsg("8000000000401", { uidFrom: "0", idTo: OWN_ID, content: "ghi chú", ts: String(Date.now() - 60_000) })]);
    try {
      setPolicy(s.db, FRIEND_A, { mode: "blocked" });
      const read = await callTool(s.mcp, "get_messages", { conversation: "nguyen van dat" });
      assert.equal(read.isError, false);
      for (const [tool, args] of [
        ["send_message", { conversation: "nguyen van dat", text: "x" }], ["react_to_message", { message: "8000000000001", reaction: "heart" }],
        ["mark_conversation_read", { conversation: "nguyen van dat" }],
      ] as const) {
        const r = await callTool(s.mcp, tool, args);
        assert.equal(r.data.status, "refused", tool);
        assert.match(String(r.data.reason), /chế độ Chặn/, tool);
      }
      assert.equal(count(s.db, "drafts"), 0);
      assert.equal(s.client.count("sendMessage"), 0);
    } finally {
      await s.done();
    }
  });
});

describe("MCP media tools", () => {
  test("download_media: sha256-named 0600 file in a 0700 dir, deduped, image returned inline; cap and traversal refused", async () => {
    const png = PNG.sync.write(new PNG({ width: 2, height: 2 }));
    const server = await startMediaServer({ "/p1.png": { body: png, contentType: "image/png" }, "/p2.png": { body: png }, "/huge": { body: Buffer.alloc(9000) } });
    const s = await setup("media:\n  max_bytes: 4096\n", [
      photoAt("8100000000001", server.url("/p1.png")), photoAt("8100000000002", server.url("/p2.png"), 1), photoAt("8100000000003", server.url("/huge"), 2),
    ], { downloadPolicy: localOnly });
    try {
      const before = await callTool(s.mcp, "list_attachments", { message: "8100000000001" });
      assert.equal((before.data.attachments as Array<{ local_file: unknown }>)[0]?.local_file, null);

      const d1 = await callTool(s.mcp, "download_media", { message: "8100000000001" });
      const r1 = (d1.data.results as Array<{ status: string; file: { path: string; sha256: string; mime_type: string } }>)[0];
      assert.equal(r1?.status, "downloaded");
      const sha = createHash("sha256").update(png).digest("hex");
      assert.equal(r1?.file.sha256, sha);
      assert.equal(r1?.file.mime_type, "image/png");
      assert.equal(r1?.file.path, path.join(s.config.paths.mediaDir, sha.slice(0, 2), `${sha}.png`));
      assert.equal(fs.statSync(r1.file.path).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.dirname(r1.file.path)).mode & 0o777, 0o700);
      const image = d1.result.content.find((c) => c.type === "image");
      assert.equal(image?.type === "image" ? image.data : null, png.toString("base64"));

      const again = await callTool(s.mcp, "download_media", { message: "8100000000001", ordinal: 0 });
      assert.equal((again.data.results as Array<{ status: string }>)[0]?.status, "cached");
      assert.equal(server.hits["/p1.png"], 1);
      const dup = await callTool(s.mcp, "download_media", { message: "8100000000002" });
      assert.equal((dup.data.results as Array<{ status: string }>)[0]?.status, "deduplicated");
      assert.equal(fs.readdirSync(path.dirname(r1.file.path)).length, 1, "one copy on disk");

      const huge = await callTool(s.mcp, "download_media", { message: "8100000000003" });
      assert.equal(huge.isError, true);
      assert.equal((huge.data.results as Array<{ code: string }>)[0]?.code, "too_large");

      const got = await callTool(s.mcp, "get_attachment", { message: "8100000000001" });
      assert.equal((got.data.attachment as { local_file: { sha256: string } }).local_file.sha256, sha);
      assert.ok(got.result.content.some((c) => c.type === "image"));

      // a tampered row can never make the server read outside the media dir
      s.db.prepare("UPDATE media_files SET rel_path = '../../../../etc/passwd' WHERE message_id = (SELECT id FROM messages WHERE msg_id = '8100000000001')").run();
      const evil = await callTool(s.mcp, "get_attachment", { message: "8100000000001" });
      assert.equal(evil.isError, true);
      assert.match(String(evil.data.error), /ngoài thư mục media/);
    } finally {
      await s.done();
      await server.close();
    }
  });
});

describe("MCP media tools: ranges, budgets, on-demand and the CDN policy (review plausible 2 and 6)", () => {
  test("download_media over a conversation's time range stops at max_files or the byte budget; get_attachment fetches on demand", async () => {
    const png = (w: number) => PNG.sync.write(new PNG({ width: w, height: 1 }));
    const files = [png(10), png(20), png(30), png(40)];
    const server = await startMediaServer(Object.fromEntries(files.map((b, i) => [`/r${i}.png`, { body: b, contentType: "image/png" }])));
    const s = await setup("", files.map((_, i) => photoAt(`820000000000${i}`, server.url(`/r${i}.png`), i * 1000)), { downloadPolicy: localOnly });
    try {
      const T = T0 + 900_000;
      const bad = await callTool(s.mcp, "download_media", { message: "8200000000000", conversation: "nguyen van dat" });
      assert.equal(bad.isError, true);
      const inverted = await callTool(s.mcp, "download_media", { conversation: "nguyen van dat", since: String(T + 5000), until: String(T) });
      assert.match(String(inverted.data.error), /phải trước until/);

      // newest first, two files only
      const two = await callTool(s.mcp, "download_media", { conversation: "nguyen van dat", since: String(T), max_files: 2 });
      assert.equal(two.data.stopped_by, "max_files");
      assert.deepEqual((two.data.results as Array<{ message_id: number; status: string }>).map((r) => r.status), ["downloaded", "downloaded"]);
      assert.equal(two.data.downloaded_bytes, files[3]!.length + files[2]!.length);
      // the window [T, T+2000) holds r0 and r1; a budget smaller than both stops after the first
      const budget = await callTool(s.mcp, "download_media", { conversation: "nguyen van dat", since: String(T), until: String(T + 2000), max_bytes: files[1]!.length + 1 });
      assert.equal(budget.data.stopped_by, "max_bytes");
      assert.equal((budget.data.results as unknown[]).length, 1);
      // r0 was cut off at its Content-Length (over the remaining budget): nothing of it is stored
      assert.equal(count(s.db, "media_files"), 3);
      // already stored files are free against the budget
      const again = await callTool(s.mcp, "download_media", { conversation: "nguyen van dat", since: String(T + 1000), max_bytes: 1 });
      assert.deepEqual((again.data.results as Array<{ status: string }>).map((r) => r.status), ["cached", "cached", "cached"]);
      assert.equal(again.data.downloaded_bytes, 0);

      // review round 2 nit: stored files count against neither budget, so a repeated small call moves on to older
      // files, and next_until continues a stopped walk
      const fresh = await setup("", files.map((_, i) => photoAt(`830000000000${i}`, server.url(`/r${i}.png`), i * 1000)), { downloadPolicy: localOnly });
      try {
        const step = async (until?: string) => callTool(fresh.mcp, "download_media", { conversation: "nguyen van dat", max_files: 1, ...(until ? { until } : {}) });
        const first = await step();
        assert.equal(first.data.stopped_by, "max_files");
        assert.deepEqual((first.data.results as Array<{ status: string }>).map((r) => r.status), ["downloaded"]);
        // the same call again: r3 is cached (free), so it fetches r2 instead of stopping at r3
        const second = await step();
        assert.deepEqual((second.data.results as Array<{ status: string }>).map((r) => r.status), ["downloaded", "cached"]);
        assert.equal(second.data.cached_files, 1);
        // next_until resumes below what was handled: r1 then r0
        const third = await step(String((second.data.next_until as { epoch_ms: number }).epoch_ms));
        assert.deepEqual((third.data.results as Array<{ message_id: number; status: string }>).map((r) => r.status), ["downloaded"]);
        const last = await step(String((third.data.next_until as { epoch_ms: number }).epoch_ms));
        assert.deepEqual((last.data.results as Array<{ status: string }>).map((r) => r.status), ["downloaded"]);
        assert.equal(last.data.stopped_by, null);
        assert.equal(last.data.next_until, null);
        assert.equal(count(fresh.db, "media_files"), 4);
      } finally {
        await fresh.done();
      }

      // get_attachment downloads what is missing, unless told not to
      const meta = await callTool(s.mcp, "get_attachment", { message: "8200000000000", download: false });
      assert.equal((meta.data.attachment as { local_file: unknown }).local_file, null);
      const got = await callTool(s.mcp, "get_attachment", { message: "8200000000000" });
      assert.equal((got.data.attachment as { local_file: { sha256: string } }).local_file.sha256, createHash("sha256").update(files[0]!).digest("hex"));
      assert.ok(got.result.content.some((c) => c.type === "image"));
      assert.equal(count(s.db, "media_files"), 4);
    } finally {
      await s.done();
      await server.close();
    }
  });

  test("without the test seam the CDN policy applies: a non-CDN URL is refused before any request", async () => {
    const server = await startMediaServer({ "/x.png": { body: PNG.sync.write(new PNG({ width: 1, height: 1 })), contentType: "image/png" } });
    const s = await setup("", [photoAt("8300000000001", server.url("/x.png"))]);
    try {
      const got = await callTool(s.mcp, "get_attachment", { message: "8300000000001" });
      assert.equal((got.data.download_error as { code: string }).code, "url_not_allowed");
      const d = await callTool(s.mcp, "download_media", { message: "8300000000001" });
      assert.equal((d.data.results as Array<{ code: string }>)[0]?.code, "url_not_allowed");
      assert.equal(server.hits["/x.png"], undefined);
    } finally {
      await s.done();
      await server.close();
    }
  });
});

describe("MCP over HTTP (127.0.0.1, bearer token)", () => {
  const TOKEN = "t".repeat(40);

  test("refuses to start without a token", async () => {
    const s = await setup();
    try {
      await assert.rejects(McpModule.serveHttp({ ...s.ctx, config: { ...s.config, http: { ...s.config.http, token: null } } }), HttpConfigError);
    } finally {
      await s.done();
    }
  });

  test("a port someone already listens on is refused with a clear error, by the preflight and by the bind itself (ADR-0005)", async () => {
    const s = await setup();
    const first = await McpModule.serveHttp({ ...s.ctx, config: { ...s.config, http: { ...s.config.http, port: 0, token: TOKEN } } });
    try {
      const port = Number(new URL(first.url).port);
      const taken = { ...s.config, http: { ...s.config.http, port, token: TOKEN } };
      await assert.rejects(McpModule.assertHttpPortFree(taken), (e: unknown) => e instanceof HttpPortInUseError && new RegExp(`Cổng HTTP ${port}.*lsof`).test(e.message));
      await assert.rejects(McpModule.serveHttp({ ...s.ctx, config: taken }), HttpPortInUseError);
    } finally {
      await first.close();
      await s.done();
    }
  });

  test("401 without or with a wrong token, 403 for a foreign Host; works with the token", async () => {
    const s = await setup();
    const handle = await McpModule.serveHttp({ ...s.ctx, config: { ...s.config, http: { ...s.config.http, port: 0, token: TOKEN } } });
    try {
      assert.match(handle.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
      const post = (headers: Record<string, string>, body: Buffer = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })), chunked = false) => new Promise<number>((resolve, reject) => {
        const req = http.request(handle.url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        if (!chunked) return req.end(body);
        // no content-length: the server must count the bytes itself
        const step = 256 * 1024;
        let i = 0;
        const pump = () => {
          while (i < body.length) {
            const ok = req.write(body.subarray(i, i + step));
            i += step;
            if (!ok) return req.once("drain", pump);
          }
          req.end();
        };
        pump();
      });
      assert.equal(await post({}), 401);
      assert.equal(await post({ authorization: `Bearer ${"x".repeat(40)}` }), 401);
      assert.equal(await post({ authorization: `Bearer ${TOKEN}`, host: "evil.example" }), 403);
      assert.equal(await post({ authorization: `Bearer ${TOKEN}`, origin: "https://evil.example" }), 403);
      // QA D8: the scheme is case-insensitive; a body over 4 MiB is a 413, with or without content-length
      assert.equal(await post({ authorization: `bearer ${TOKEN}` }), 200);
      assert.equal(await post({ authorization: `BEARER  ${TOKEN}` }), 200);
      const big = Buffer.alloc(4 * 1024 * 1024 + 1, 0x20);
      assert.equal(await post({ authorization: `Bearer ${TOKEN}` }, big), 413);
      assert.equal(await post({ authorization: `Bearer ${TOKEN}`, "transfer-encoding": "chunked" }, big, true), 413);

      const client = new Client({ name: "http-agent", version: "1.0.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(handle.url), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }));
      const { tools } = await client.listTools();
      assert.ok(tools.some((t) => t.name === "get_messages"));
      const r = await callTool(client, "get_messages", { conversation: "nguyen van dat", limit: 1 });
      assert.equal(r.isError, false);
      await client.close();
    } finally {
      await handle.close();
      await s.done();
    }
  });

  test("the token is compared in constant time and never accepted by prefix", () => {
    assert.equal(McpModule.tokenMatches(`Bearer ${TOKEN}`, TOKEN), true);
    assert.equal(McpModule.tokenMatches(`Bearer ${TOKEN.slice(0, 39)}`, TOKEN), false);
    assert.equal(McpModule.tokenMatches(`Bearer ${TOKEN}x`, TOKEN), false);
    assert.equal(McpModule.tokenMatches(TOKEN, TOKEN), false);
    assert.equal(McpModule.tokenMatches(undefined, TOKEN), false);
  });
});

describe("MCP over stdio (built dist/cli.js)", () => {
  test("stdout carries only JSON-RPC frames; logs go to stderr; no listener; no session → clear tool error", async () => {
    const cli = path.resolve("dist/cli.js");
    assert.ok(fs.existsSync(cli), "dist/cli.js is missing: run `make build` (make test builds it first)");
    const tmp = tempDir();
    try {
      const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: tmp.dir };
      const child = spawn(process.execPath, [cli, "--data-dir", path.join(tmp.dir, "data"), "mcp"], { env, stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (c: Buffer) => { stdout += c.toString("utf8"); });
      child.stderr.on("data", (c: Buffer) => { stderr += c.toString("utf8"); });
      const send = (o: unknown) => child.stdin.write(JSON.stringify(o) + "\n");
      const responses = () => stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { tools?: unknown[]; isError?: boolean; content?: Array<{ text: string }> } });
      const waitFor = async (id: number) => {
        for (let i = 0; i < 200 && !responses().some((r) => r.id === id); i++) await new Promise((r) => setTimeout(r, 25));
      };
      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stdio-test", version: "1" } } });
      await waitFor(1);
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_stats", arguments: {} } });
      send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "sync_now", arguments: { scope: "contacts" } } });
      await waitFor(4);
      child.stdin.end();
      const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
      assert.equal(code, 0);

      const lines = stdout.split("\n").filter(Boolean);
      for (const l of lines) assert.equal((JSON.parse(l) as { jsonrpc: string }).jsonrpc, "2.0", `non-protocol stdout line: ${l}`);
      type Frame = ReturnType<typeof responses>[number];
      const byId = new Map<number | undefined, Frame>(responses().map((r) => [r.id, r]));
      // the write tools are listed with sending off too: they refuse at the call (ADR-0010); drafts are always listed
      assert.equal(byId.get(2)?.result?.tools?.length, READ_TOOLS.length + WRITE_TOOLS.length);
      assert.notEqual(byId.get(3)?.result?.isError, true);
      assert.equal(byId.get(4)?.result?.isError, true);
      const noSession = byId.get(4)?.result?.content?.[0]?.text ?? "";
      assert.match(noSession, /Chưa đăng nhập/);
      // QA D6: one hint, no doubled full stop
      assert.equal(noSession.match(/login/g)?.length, 1, noSession);
      assert.doesNotMatch(noSession, /\.\./);
      assert.match(stderr, /MCP stdio sẵn sàng/);
      assert.ok(!fs.existsSync(path.join(tmp.dir, "data", "session.json")));
    } finally {
      tmp.cleanup();
    }
  });
});

/** A phone-sync message of the group with no text, like msgType 36 in the owner's archive. */
function emptyPhoneSyncMessage() {
  const conv = { ...phoneSync().conversations[0]!, threadId: GROUP_ID, type: 1, partition: "group/NOISE", messages: [] };
  const msg = { msgId: "6000000000036", cliMsgId: "16000000000036", uidFrom: FRIEND_A, ts: T0 + 700_000, msgType: 36, status: 0, content: "" };
  const mapped = MessageMapper.fromSyncedMessage(conv, msg, OWN_ID);
  assert.ok(mapped);
  return mapped;
}

/** setup() plus a photo, a file and a text-less phone-sync message. */
async function setupRange(yaml = "", over: Parameters<typeof testContext>[2] = {}) {
  const s = await setup(yaml, [MSG.photo(), MSG.file()], over);
  new IngestPayloadUseCase(s.db, s.accountId).message(emptyPhoneSyncMessage());
  return s;
}

const SINCE = "2026-12-01T07:59:00+07:00"; // T0 - 1 min
const UNTIL = String(T0 + 3_600_000); // epoch ms

describe("MCP read tools for a time range (daily summary)", () => {
  test("list_messages_in_range keeps one sender's messages across conversations; an unknown sender is an error", async () => {
    const s = await setup();
    try {
      type Row = { sender: { zalo_uid: string }; conversation: { thread_type: string } };
      const all = (await callTool(s.mcp, "list_messages_in_range", { since: SINCE, until: UNTIL })).data.messages as Row[];
      const dat = (await callTool(s.mcp, "list_messages_in_range", { since: SINCE, until: UNTIL, sender: "Nguyễn Văn Đạt" })).data.messages as Row[];
      assert.deepEqual(dat, all.filter((m) => m.sender.zalo_uid === FRIEND_A));
      assert.deepEqual(new Set(dat.map((m) => m.conversation.thread_type)), new Set(["user", "group"]), "1-1 and group messages");
      const stranger = (await callTool(s.mcp, "list_messages_in_range", { since: SINCE, until: UNTIL, sender: "le khach", thread_type: "group" })).data.messages as Row[];
      assert.ok(stranger.length >= 1 && stranger.every((m) => m.sender.zalo_uid === STRANGER));
      const none = await callTool(s.mcp, "list_messages_in_range", { since: SINCE, until: UNTIL, sender: "không ai cả" });
      assert.equal(none.data.not_found, true);
    } finally {
      await s.done();
    }
  });

  test("list_messages_in_range: every conversation, oldest first, with conversation, sender, kind, msg_type, quote, mentions, attachment metadata; empty text kept", async () => {
    const s = await setupRange();
    try {
      const r = await callTool(s.mcp, "list_messages_in_range", { since: SINCE, until: UNTIL });
      assert.equal(r.isError, false, JSON.stringify(r.data));
      type M = Record<string, unknown> & { msg_id: string; sent_at: { iso: string; epoch_ms: number }; conversation: Record<string, unknown>; sender: Record<string, unknown> };
      const msgs = r.data.messages as M[];
      assert.equal(msgs.length, count(s.db, "messages", "sent_at >= ? AND sent_at < ?", T0 - 60_000, T0 + 3_600_000));
      const times = msgs.map((m) => m.sent_at.epoch_ms);
      assert.deepEqual(times, [...times].sort((a, b) => a - b));
      assert.match(msgs[0]!.sent_at.iso, /^2026-12-01T\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d$/);
      const byId = new Map(msgs.map((m) => [m.msg_id, m]));
      // 1-1 and group in one list, each with its conversation title and type
      assert.deepEqual(byId.get("8000000000001")?.conversation, { conversation_id: byId.get("8000000000001")?.conversation_id, thread_type: "user", zalo_thread_id: FRIEND_A, title: "Nguyễn Văn Đạt", is_title_fallback: false });
      assert.equal(byId.get("8000000000101")?.conversation.title, "Gia đình 🏡");
      assert.equal(byId.get("8000000000101")?.conversation.thread_type, "group");
      assert.deepEqual(byId.get("8000000000002")?.sender, { zalo_uid: OWN_ID, name: "Chủ Tài Khoản", is_self: true });
      assert.equal(byId.get("8000000000001")?.kind, "text");
      assert.equal(typeof byId.get("8000000000001")?.msg_type, "string");
      assert.equal((byId.get("8000000000009")?.quote as { text: string }).text, "Chào anh, hôm nay trời đẹp quá! Đi Đà Nẵng không?");
      assert.deepEqual(byId.get("8000000000101")?.mentions, [{ zalo_uid: STRANGER, name: "Lê Khách", is_all: false }]);
      // media: metadata only, never content
      const photo = byId.get("8000000000004")?.attachments as Array<Record<string, unknown>>;
      assert.equal(photo[0]?.kind, "photo");
      assert.equal(photo[0]?.has_url, true);
      assert.equal(photo[0]?.url, undefined);
      const file = byId.get("8000000000005")?.attachments as Array<Record<string, unknown>>;
      assert.equal(file[0]?.file_name, "Hợp đồng thuê nhà.pdf");
      assert.equal(file[0]?.size_bytes, 248331);
      // a message without text is listed with its type, not dropped
      const empty = byId.get("6000000000036");
      assert.ok(empty, "msgType 36 message is listed");
      assert.equal(empty.text, null);
      assert.equal(empty.msg_type, "sync:36");
      assert.equal(empty.kind, "text");
      assert.equal(r.data.next_cursor, null);
      assert.equal(s.client.calls.length, 0, "no Zalo call");
    } finally {
      await s.done();
    }
  });

  test("list_messages_in_range pages with a cursor in both orders; filters by conversation name and thread type; bad ranges are errors", async () => {
    const s = await setupRange();
    try {
      const all = (await callTool(s.mcp, "list_messages_in_range", { since: SINCE, until: UNTIL })).data.messages as Array<{ message_id: number }>;
      for (const order of ["oldest", "newest"] as const) {
        const seen: number[] = [];
        let cursor: string | null | undefined;
        do {
          const p = await callTool(s.mcp, "list_messages_in_range", { since: SINCE, until: UNTIL, order, limit: 2, ...(cursor ? { cursor } : {}) });
          assert.equal(p.isError, false);
          seen.push(...(p.data.messages as Array<{ message_id: number }>).map((m) => m.message_id));
          cursor = p.data.next_cursor as string | null;
        } while (cursor);
        const expected = all.map((m) => m.message_id);
        assert.deepEqual(seen, order === "oldest" ? expected : [...expected].reverse());
      }
      const group = await callTool(s.mcp, "list_messages_in_range", { since: SINCE, until: UNTIL, conversation: "gia dinh" });
      const groupMsgs = group.data.messages as Array<{ conversation: { title: string } }>;
      assert.ok(groupMsgs.length >= 3);
      assert.ok(groupMsgs.every((m) => m.conversation.title === "Gia đình 🏡"));
      const users = await callTool(s.mcp, "list_messages_in_range", { since: SINCE, until: UNTIL, thread_type: "user" });
      assert.ok((users.data.messages as Array<{ conversation: { thread_type: string } }>).every((m) => m.conversation.thread_type === "user"));
      // a cursor belongs to its query
      const first = await callTool(s.mcp, "list_messages_in_range", { since: SINCE, until: UNTIL, limit: 1 });
      const foreign = await callTool(s.mcp, "list_messages_in_range", { since: SINCE, until: UNTIL, thread_type: "group", limit: 1, cursor: first.data.next_cursor });
      assert.equal(foreign.isError, true);
      assert.equal((await callTool(s.mcp, "list_messages_in_range", { since: UNTIL, until: SINCE })).isError, true);
      assert.equal((await callTool(s.mcp, "list_messages_in_range", { since: "hôm qua" })).isError, true);
    } finally {
      await s.done();
    }
  });

  test("list_active_conversations: per conversation count, own count, first and last time, most recent first", async () => {
    const s = await setupRange();
    try {
      const r = await callTool(s.mcp, "list_active_conversations", { since: SINCE, until: UNTIL });
      assert.equal(r.isError, false, JSON.stringify(r.data));
      type C = { conversation_id: number; title: string; thread_type: string; message_count: number; own_message_count: number; first_message_at: { epoch_ms: number }; last_message_at: { epoch_ms: number } };
      const list = r.data.conversations as C[];
      const lasts = list.map((c) => c.last_message_at.epoch_ms);
      assert.deepEqual(lasts, [...lasts].sort((a, b) => b - a));
      for (const c of list) {
        assert.equal(c.message_count, count(s.db, "messages", "conversation_id = ? AND sent_at >= ? AND sent_at < ?", c.conversation_id, T0 - 60_000, T0 + 3_600_000));
      }
      const dat = list.find((c) => c.title === "Nguyễn Văn Đạt");
      assert.equal(dat?.thread_type, "user");
      assert.equal(dat?.own_message_count, 2); // selfText and reply
      assert.equal(dat?.first_message_at.epoch_ms, T0);
      assert.equal(r.data.message_count, list.reduce((n, c) => n + c.message_count, 0));
      const page = await callTool(s.mcp, "list_active_conversations", { since: SINCE, until: UNTIL, limit: 1 });
      const next = await callTool(s.mcp, "list_active_conversations", { since: SINCE, until: UNTIL, limit: 1, cursor: page.data.next_cursor });
      assert.deepEqual([...(page.data.conversations as C[]), ...(next.data.conversations as C[])].map((c) => c.conversation_id), list.slice(0, 2).map((c) => c.conversation_id));
    } finally {
      await s.done();
    }
  });

  test("get_archive_coverage: newest stored message, per source, listener running or not, latest runs with a stale one reported", async () => {
    const s = await setupRange();
    try {
      let r = await callTool(s.mcp, "get_archive_coverage");
      assert.equal(r.isError, false, JSON.stringify(r.data));
      const m = r.data.messages as { stored: number; newest_message_at: { epoch_ms: number }; sources: Array<{ source: string }> };
      assert.equal(m.stored, count(s.db, "messages"));
      assert.equal(m.newest_message_at.epoch_ms, one<{ t: number }>(s.db, "SELECT MAX(sent_at) AS t FROM messages").t);
      assert.ok(m.sources.some((x) => x.source === "phone_sync"));
      assert.equal(r.data.is_listener_running, false);
      assert.match(String(r.data.note), /No listener/);
      // QA F2: enabled in the config, but nothing runs it without a daemon
      assert.deepEqual(pick(r.data.periodic_sync, "enabled", "is_active"), { enabled: true, is_active: false });
      assert.match(String((r.data.periodic_sync as { note: string }).note), /no daemon is running/);
      assert.match(String(r.data.note), /No periodic sync is happening/);
      let status = await callTool(s.mcp, "get_sync_status");
      assert.deepEqual(pick(status.data.periodic_sync, "enabled", "is_active"), { enabled: true, is_active: false });
      assert.equal((r.data.last_account_sync as { status: string }).status, "done");
      assert.equal(r.data.last_phone_sync, null);
      // a listener run whose process stopped sending heartbeats long ago
      new SyncRunRepository(s.db, () => T0).startRun(s.accountId, "listen", 999_999);
      new ListenerLeaseRepository(s.db).acquire(s.accountId, { holderId: "test-daemon", holderKind: "daemon", pid: process.pid, hostname: os.hostname() });
      r = await callTool(s.mcp, "get_archive_coverage");
      assert.equal(r.data.is_listener_running, true);
      assert.deepEqual(pick(r.data.periodic_sync, "enabled", "is_active", "note"), { enabled: true, is_active: true, note: undefined });
      assert.doesNotMatch(String(r.data.note), /periodic/);
      status = await callTool(s.mcp, "get_sync_status");
      assert.equal((status.data.periodic_sync as { is_active: boolean }).is_active, true);
      assert.equal((r.data.accounts as Array<{ listener: { holder_kind: string } }>)[0]?.listener.holder_kind, "daemon");
      assert.equal((r.data.last_listener_run as { status: string }).status, "stale");
      assert.equal(count(s.db, "sync_runs", "status = 'running'"), 1, "a stale row is reported, not marked");
    } finally {
      await s.done();
    }
  });
});

describe("MCP archive mode (review: a snapshot that cannot see -wal)", () => {
  test("archive_mode is reported; a snapshot missing recent writes replaces the 'current up to now' note with a warning", async () => {
    let state = { mode: "shared" as "shared" | "snapshot", isMissingRecentWrites: false };
    const s = await setupRange("", { archiveState: () => state });
    try {
      new ListenerLeaseRepository(s.db).acquire(s.accountId, { holderId: "test-daemon", holderKind: "daemon", pid: process.pid, hostname: os.hostname() });
      let r = await callTool(s.mcp, "get_archive_coverage");
      assert.equal(r.data.archive_mode, "shared");
      assert.equal(r.data.is_listener_running, true);
      assert.match(String(r.data.note), /current up to now/);
      assert.equal((await callTool(s.mcp, "get_sync_status")).data.archive_mode, "shared");

      state = { mode: "snapshot", isMissingRecentWrites: false };
      r = await callTool(s.mcp, "get_archive_coverage");
      assert.equal(r.data.archive_mode, "snapshot");
      assert.match(String(r.data.note), /current up to now/, "no writer had the file open: the snapshot is complete");

      state = { mode: "snapshot", isMissingRecentWrites: true };
      r = await callTool(s.mcp, "get_archive_coverage");
      assert.equal(r.data.archive_mode, "snapshot");
      assert.equal(r.data.is_listener_running, true);
      assert.doesNotMatch(String(r.data.note), /current up to now/);
      assert.match(String(r.data.note), /^WARNING: .*recent messages may be missing/);
      const status = await callTool(s.mcp, "get_sync_status");
      assert.equal(status.data.archive_mode, "snapshot");
      assert.match(String(status.data.archive_warning), /recent messages may be missing/);
    } finally {
      await s.done();
    }
  });

  test("without a read-only archive (normal mcp) the mode is shared", async () => {
    const s = await setupRange();
    try {
      assert.equal((await callTool(s.mcp, "get_archive_coverage")).data.archive_mode, "shared");
    } finally {
      await s.done();
    }
  });
});

describe("MCP periodic sync off in the config", () => {
  test("QA F2: sync.enabled false → is_active false, and the note says it is off, not that a daemon is missing", async () => {
    const s = await setupRange("sync:\n  enabled: false\n");
    try {
      const r = await callTool(s.mcp, "get_archive_coverage");
      assert.deepEqual(r.data.periodic_sync, { enabled: false, is_active: false, interval_minutes: 360, scopes: s.config.sync.scopes, runs_in: "daemon", note: "Off in the config (sync.enabled: false)." });
    } finally {
      await s.done();
    }
  });
});

describe("MCP read-only mode (mcp --read-only)", () => {
  /** A seeded database file in a temp dir, closed, then opened read-only. */
  async function setupReadOnly(yaml = "") {
    const tmp = tempDir();
    const file = path.join(tmp.dir, "zano-relay.db");
    const rw = DatabaseAdapter.openDatabase(file);
    MigrationAdapter.migrate(rw);
    const accountId = await seedArchive(rw, [MSG.photo()]);
    new IngestPayloadUseCase(rw, accountId).message(emptyPhoneSyncMessage());
    rw.close();
    const digest = () => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const before = digest();
    const db = DatabaseAdapter.openReadOnlyConnection(file);
    const config = loadTestConfig(tmp.dir, yaml);
    const t = testContext(db, config, { isReadOnly: true });
    const client = await connectInMemory(t.ctx);
    return { ...t, db, file, before, digest, mcp: client, done: async () => { await client.close(); db.close(); tmp.cleanup(); } };
  }

  test("lists only the archive tools (no sync, download or write tool, even with send.enabled) and every one runs on a read-only connection", async () => {
    const s = await setupReadOnly(SEND_ON(["4001000000000000501"]));
    try {
      const { tools } = await s.mcp.listTools();
      assert.deepEqual(tools.map((t) => t.name).sort(), [...ARCHIVE_TOOLS].sort());
      assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true));
      assert.match(s.mcp.getInstructions() ?? "", /^READ-ONLY server/, "the read-only sentence comes first");
      const calls: Array<[string, Record<string, unknown>]> = [
        ["list_conversations", {}], ["get_messages", { conversation: "gia dinh" }], ["search_messages", { query: "da nang" }],
        ["get_message", { message: "8000000000001" }], ["list_messages_in_range", { since: SINCE, until: UNTIL }],
        ["list_active_conversations", { since: SINCE, until: UNTIL }], ["list_contacts", {}], ["get_contact", { contact: "Nguyễn Văn Đạt" }],
        ["list_groups", {}], ["get_group_members", { group: "gia dinh" }], ["get_stats", {}], ["get_sync_status", {}],
        ["get_sync_status", { conversation: "gia dinh" }], ["get_archive_coverage", {}], ["list_attachments", { conversation: FRIEND_A }],
        ["search_messages", { query: "nhé", sender: "Nguyễn Văn Đạt", thread_type: "group", since: SINCE, until: UNTIL, order: "newest" }],
        ["list_messages_in_range", { since: SINCE, until: UNTIL, sender: "le khach" }], ["list_attachments", { message: "8000000000004" }],
        ["list_drafts", {}],
      ];
      assert.deepEqual([...new Set(calls.map(([n]) => n))].sort(), [...ARCHIVE_TOOLS].sort(), "every archive tool is called");
      for (const [name, args] of calls) {
        const r = await callTool(s.mcp, name, args);
        assert.equal(r.isError, false, `${name}: ${JSON.stringify(r.data)}`);
      }
      // tools that would sync or send do not exist here, even when called by name
      for (const name of ["send_message", "sync_now"]) {
        const r = await callTool(s.mcp, name, name === "send_message" ? { conversation: GROUP_ID, text: "x" } : {});
        assert.equal(r.isError, true, name);
        assert.match(String(r.data.error), /not found/, `${name}: ${JSON.stringify(r.data)}`);
      }
      // the connection really is read-only, and the file did not change
      assert.throws(() => s.db.exec("UPDATE messages SET content_text = 'x'"), /readonly/i);
      assert.equal(s.digest(), s.before);
      assert.equal(s.client.calls.length, 0, "no Zalo call");
    } finally {
      await s.done();
    }
  });

  test("over HTTP (mcp --read-only --http): the same archive tools, and nothing else, behind the bearer token", async () => {
    const s = await setupReadOnly(SEND_ON(["4001000000000000501"]));
    const token = "r".repeat(40);
    const handle = await McpModule.serveHttp({ ...s.ctx, config: { ...s.ctx.config, http: { ...s.ctx.config.http, port: 0, token } } });
    const client = new Client({ name: "http-reader", version: "1.0.0" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(handle.url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((t) => t.name).sort(), [...ARCHIVE_TOOLS].sort());
      assert.equal((await callTool(client, "list_messages_in_range", { since: SINCE, until: UNTIL })).isError, false);
      const send = await callTool(client, "send_message", { conversation: GROUP_ID, text: "x" });
      assert.equal(send.isError, true);
      assert.match(String(send.data.error), /not found/);
      assert.equal(s.digest(), s.before);
    } finally {
      await client.close();
      await handle.close();
      await s.done();
    }
  });

  test("pendingMigrations reads without writing; an un-migrated file reports every migration", () => {
    const tmp = tempDir();
    try {
      const file = path.join(tmp.dir, "old.db");
      const rw = DatabaseAdapter.openDatabase(file);
      rw.exec("CREATE TABLE t (x INTEGER)");
      rw.close();
      const ro = DatabaseAdapter.openReadOnlyConnection(file);
      assert.equal(MigrationAdapter.pendingMigrations(ro).length, MigrationAdapter.loadMigrations().length);
      ro.close();
      assert.throws(() => DatabaseAdapter.openReadOnlyConnection(path.join(tmp.dir, "missing.db")), /không tồn tại/);
    } finally {
      tmp.cleanup();
    }
  });
});

describe("MCP read-only over stdio (built dist/cli.js)", () => {
  /** Run `node dist/cli.js <args>`, send JSON-RPC lines, return stdout frames by id, stderr and the exit code (stdout of a non-MCP command is kept as text). */
  async function runCli(args: string[], home: string, requests: Array<Record<string, unknown>>) {
    const child = spawn(process.execPath, [path.resolve("dist/cli.js"), ...args], { env: { PATH: process.env.PATH ?? "", HOME: home }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => { stdout += c.toString("utf8"); });
    child.stderr.on("data", (c: Buffer) => { stderr += c.toString("utf8"); });
    const frames = () => stdout.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as { id?: number; result?: Record<string, unknown> });
    const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
    for (const r of requests) {
      child.stdin.write(JSON.stringify(r) + "\n");
      if (typeof r.id === "number") {
        for (let i = 0; i < 200 && !frames().some((f) => f.id === r.id) && child.exitCode === null; i++) await new Promise((res) => setTimeout(res, 25));
      }
    }
    child.stdin.end();
    const code = await closed;
    return { code, stderr, byId: new Map(frames().map((f) => [f.id, f])) };
  }

  const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stdio-test", version: "1" } } };

  test("serves the archive tools from a database it never writes; without a database it exits 78 and says what to do", async () => {
    assert.ok(fs.existsSync("dist/cli.js"), "dist/cli.js is missing: run `make build`");
    const tmp = tempDir();
    try {
      const dataDir = path.join(tmp.dir, "data");
      const missing = await runCli(["--data-dir", dataDir, "mcp", "--read-only"], tmp.dir, [INIT]);
      assert.equal(missing.code, 78);
      assert.match(missing.stderr, /Chưa có dữ liệu/);
      assert.ok(!fs.existsSync(path.join(dataDir, "zano-relay.db")), "no database is created");

      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      const file = path.join(dataDir, "zano-relay.db");
      const rw = DatabaseAdapter.openDatabase(file);
      MigrationAdapter.migrate(rw);
      await seedArchive(rw);
      rw.close();
      const before = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
      const run = await runCli(["--data-dir", dataDir, "mcp", "--read-only"], tmp.dir, [
        INIT, { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 2, method: "tools/list" },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_messages_in_range", arguments: { since: SINCE, until: UNTIL } } },
      ]);
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual((run.byId.get(2)?.result?.tools as Array<{ name: string }>).map((t) => t.name).sort(), [...ARCHIVE_TOOLS].sort());
      const call = run.byId.get(3)?.result as { isError?: boolean; structuredContent: { messages: unknown[] } };
      assert.notEqual(call.isError, true);
      assert.ok(call.structuredContent.messages.length >= 5);
      assert.match(run.stderr, /chỉ đọc/);
      assert.equal(createHash("sha256").update(fs.readFileSync(file)).digest("hex"), before);
    } finally {
      tmp.cleanup();
    }
  });

  test("QA F1: no -wal/-shm and a data dir this process cannot write (a sandboxed bot) → served from an immutable snapshot, nothing created", async () => {
    const tmp = tempDir();
    const dataDir = path.join(tmp.dir, "data");
    try {
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      const file = path.join(dataDir, "zano-relay.db");
      const rw = DatabaseAdapter.openDatabase(file);
      MigrationAdapter.migrate(rw);
      await seedArchive(rw);
      rw.close();
      const before = fs.readdirSync(dataDir).sort();
      fs.chmodSync(dataDir, 0o500);
      const run = await runCli(["--data-dir", dataDir, "mcp", "--read-only"], tmp.dir, [
        INIT, { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_messages_in_range", arguments: { since: SINCE, until: UNTIL } } },
      ]);
      assert.equal(run.code, 0, run.stderr);
      assert.match(String(run.byId.get(1)?.result?.instructions), /^READ-ONLY server/);
      const call = run.byId.get(2)?.result as { isError?: boolean; structuredContent: { messages: unknown[] } };
      assert.notEqual(call.isError, true, JSON.stringify(call));
      assert.ok(call.structuredContent.messages.length >= 5);
      assert.match(run.stderr, /immutable/);
      assert.deepEqual(fs.readdirSync(dataDir).sort(), before, "no -wal/-shm or other file is created");
    } finally {
      fs.chmodSync(dataDir, 0o700);
      tmp.cleanup();
    }
  });

  test("review: a writer's -wal/-shm this process cannot open → snapshot, a WARNING note instead of 'current up to now', and a logged warning", async () => {
    const tmp = tempDir();
    const dataDir = path.join(tmp.dir, "data");
    const file = path.join(dataDir, "zano-relay.db");
    const sides = (mode: number): void => { for (const s of ["-wal", "-shm"]) if (fs.existsSync(file + s)) fs.chmodSync(file + s, mode); };
    let rw: ReturnType<typeof DatabaseAdapter.openDatabase> | null = null;
    try {
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      rw = DatabaseAdapter.openDatabase(file);
      MigrationAdapter.migrate(rw);
      const accountId = await seedArchive(rw);
      // the daemon: everything so far checkpointed into the file, then a lease and messages only in -wal
      rw.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      rw.exec("PRAGMA wal_autocheckpoint = 0");
      new ListenerLeaseRepository(rw).acquire(accountId, { holderId: "test-daemon", holderKind: "daemon", pid: process.pid, hostname: os.hostname() });
      new IngestPayloadUseCase(rw, accountId).message(MessageMapper.fromZaloMessage(userMsg("9100000000001", { content: "chỉ có trong -wal" }), "listen", OWN_ID));
      sides(0o000);
      fs.chmodSync(dataDir, 0o500);
      const run = await runCli(["--data-dir", dataDir, "mcp", "--read-only"], tmp.dir, [
        INIT, { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_archive_coverage", arguments: {} } },
      ]);
      assert.equal(run.code, 0, run.stderr);
      const data = (run.byId.get(2)?.result as { structuredContent: Record<string, unknown> }).structuredContent;
      assert.equal(data.archive_mode, "snapshot");
      assert.match(String(data.note), /^WARNING: .*recent messages may be missing/);
      assert.doesNotMatch(String(data.note), /current up to now/);
      assert.match(run.stderr, /WARN.*-wal\/-shm/);
      const stored = (data.messages as { stored: number }).stored;
      assert.equal(stored, count(rw, "messages") - 1, "the message only in -wal is not visible, which the warning says");
    } finally {
      fs.chmodSync(dataDir, 0o700);
      sides(0o600);
      rw?.close();
      tmp.cleanup();
    }
  });

  test("QA F3: refusals for a named instance give commands with --instance <name> (missing database, pending migrations)", async () => {
    const tmp = tempDir();
    try {
      assert.equal((await runCli(["instance", "create", "work"], tmp.dir, [])).code, 0);
      const missing = await runCli(["--instance", "work", "mcp", "--read-only"], tmp.dir, [INIT]);
      assert.equal(missing.code, 78);
      assert.match(missing.stderr, /--instance work web\b/);
      assert.match(missing.stderr, /--instance work mcp --read-only/);

      const file = path.join(tmp.dir, ".local", "share", "zano-relay", "instances", "work", "zano-relay.db");
      const old = DatabaseAdapter.openDatabase(file);
      old.exec("CREATE TABLE t (x INTEGER)");
      old.close();
      const pending = await runCli(["--instance", "work", "mcp", "--read-only"], tmp.dir, [INIT]);
      assert.equal(pending.code, 78);
      assert.match(pending.stderr, /--instance work db:migrate/);
      assert.match(pending.stderr, /--instance work daemon/);
      assert.doesNotMatch(pending.stderr, /zano-relay db:migrate/, "never the default instance's command");
    } finally {
      tmp.cleanup();
    }
  });
});

describe("drafts in MCP (ADR-0007 §7.1, routing rule 14/12)", () => {
  test("with sending off: send_message into a Chỉ nháp conversation becomes a pending draft and sends nothing; only list_drafts exists; the owner decides", async () => {
    const s = await setup();
    try {
      const { tools } = await s.mcp.listTools();
      assert.deepEqual(tools.map((t) => t.name).filter((n) => /draft/.test(n)), ["list_drafts"]);
      assert.equal(tools.some((t) => /send_draft|approve/.test(t.name)), false, "agents never approve");
      assert.match(tools.find((t) => t.name === "send_message")?.description ?? "", /status "drafted" with a draft_id/);
      assert.match(tools.find((t) => t.name === "list_drafts")?.description ?? "", /Only the owner sends, edits or discards a draft; no tool can/);

      const created = await callTool(s.mcp, "send_message", { conversation: "nguyen van dat", text: "Hẹn 7h nhé", in_response_to: "8000000000001" });
      assert.equal(created.isError, false, JSON.stringify(created.data));
      assert.deepEqual(pick(created.data, "status", "action"), { status: "drafted", action: "send_message" });
      assert.match(String((created.data.expires_at as { iso: string }).iso), /^\d{4}-\d{2}-\d{2}T/);
      assert.equal(s.client.calls.length, 0, "no Zalo call");
      assert.equal(count(s.db, "send_attempts"), 0);

      const open = await callTool(s.mcp, "list_drafts");
      const draft = (open.data.drafts as Array<Record<string, unknown>>)[0] ?? {};
      assert.deepEqual(pick(draft, "draft_id", "status", "text", "reason"), { draft_id: created.data.draft_id, status: "pending", text: "Hẹn 7h nhé", reason: null });
      assert.equal((draft.conversation as { title: string }).title, "Nguyễn Văn Đạt");
      assert.equal(draft.in_response_to_message_id, Number(one<{ id: number }>(s.db, "SELECT id FROM messages WHERE msg_id = '8000000000001'").id));
      assert.equal(one<{ client_label: string }>(s.db, "SELECT client_label FROM drafts").client_label, "test-agent");
      // the owner discards it (config page or Cloud); the agent sees what became of it
      new DiscardDraftUseCase(s.db).execute(Number(created.data.draft_id), { who: "owner", version: 1, note: "để anh tự trả lời" });
      assert.equal(((await callTool(s.mcp, "list_drafts")).data.drafts as unknown[]).length, 0);
      const closed = await callTool(s.mcp, "list_drafts", { view: "closed" });
      assert.deepEqual(pick((closed.data.drafts as unknown[])[0], "status", "discard_reason"), { status: "discarded", discard_reason: "owner" });
      // a send the draft checks refuse is a refusal, not a draft
      const bad = await callTool(s.mcp, "send_message", { conversation: "nguyen van dat", text: "@x", mentions: ["x"] });
      assert.equal(bad.data.status, "refused");
      assert.match(String(bad.data.reason), /chỉ nhắc tên/);
      assert.equal(count(s.db, "drafts"), 1);
      assert.equal(s.client.calls.length, 0, "still no Zalo call");
    } finally {
      await s.done();
    }
  });

  test("list_drafts pages with a cursor and filters by conversation and status; an agent's send into Cho phép is sent and audited as origin mcp", async () => {
    const s = await setup(SEND_ON(["Nguyễn Văn Đạt"]), [recentOwnerTag()]);
    try {
      // Trần Thị Bích and the group keep the default Chỉ nháp: their sends become drafts
      for (const [conversation, text] of [["tran thi bich", "a"], ["gia dinh", "b"], ["tran thi bich", "c"]]) {
        const anchor = conversation === "gia dinh" ? { in_response_to: "8000000000197" } : {};
        const r = await callTool(s.mcp, "send_message", { conversation, text, ...anchor });
        assert.equal(r.data.status, "drafted", JSON.stringify(r.data));
      }
      const first = await callTool(s.mcp, "list_drafts", { limit: 2 });
      assert.deepEqual((first.data.drafts as Array<{ text: string }>).map((d) => d.text), ["a", "b"]);
      const second = await callTool(s.mcp, "list_drafts", { limit: 2, cursor: first.data.next_cursor });
      assert.deepEqual((second.data.drafts as Array<{ text: string }>).map((d) => d.text), ["c"]);
      assert.equal(second.data.next_cursor, null);
      const one1 = await callTool(s.mcp, "list_drafts", { conversation: "gia dinh" });
      assert.deepEqual((one1.data.drafts as Array<{ text: string }>).map((d) => d.text), ["b"]);
      assert.equal(((await callTool(s.mcp, "list_drafts", { status: "sent" })).data.drafts as unknown[]).length, 0);
      assert.equal((await callTool(s.mcp, "send_message", { conversation: "nguyen van dat", text: "gửi thẳng" })).data.status, "sent");
      assert.equal(count(s.db, "send_attempts", "origin = 'mcp' AND draft_id IS NULL"), 1);
      assert.equal(count(s.db, "drafts"), 3);
    } finally {
      await s.done();
    }
  });
});
