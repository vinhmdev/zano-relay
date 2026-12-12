import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OutboundOrigin } from "../../../../../../src/domains/messaging/outbound/usecases/execute_outbound_action_usecase.ts";
import { FRIEND_A, FRIEND_B, OWN_ID, userMsg } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { memoryDb, one } from "../../../../../support/database_fixture.ts";
import { conversationOf, draftClock, outboundFor } from "../../../../../support/draft_fixture.ts";
import { seedArchive } from "../../../../../support/mcp_fixture.ts";
import { setPolicy } from "../../../../../support/send_policy_fixture.ts";

/**
 * The send pipeline on the seeded archive, with the send switch read from a real temp config file (on or off).
 * `cloudThreadId` stands in for the account's linked "Cloud của tôi" thread (none when left out).
 */
async function setup(isSendEnabled: boolean, cloudThreadId?: string) {
  const dir = mkdtempSync(join(tmpdir(), "zano-relay-outbound-origin-"));
  const configFile = join(dir, "config.yaml");
  writeFileSync(configFile, `send:\n  enabled: ${isSendEnabled}\n`, { mode: 0o600 });
  const db = memoryDb();
  // a note the owner wrote to the account's own uid: a 1-1 conversation whose thread id is that uid
  await seedArchive(db, [userMsg("8000000000901", { uidFrom: "0", idTo: OWN_ID, content: "ghi chú" })]);
  const clock = draftClock();
  // limits high enough for the several sends of one test: this suite is about origins, not limits
  const { outbound, client } = outboundFor(db, clock.now, { perMinute: 100, perHour: 100 }, configFile,
    cloudThreadId === undefined ? undefined : (c) => c.zaloThreadId === cloudThreadId);
  const send = (zaloThreadId: string, by: OutboundOrigin) =>
    outbound.execute({ action: "send_message", conversation: conversationOf(db, zaloThreadId), text: "x", mentions: [], quote: null, dryRun: false }, by);
  const origin = (attemptId: number) => one<{ origin: string }>(db, "SELECT origin FROM send_attempts WHERE id = ?", attemptId).origin;
  return { db, client, send, origin, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("the account's own uid is not \"Cloud của tôi\" here: an agent's send to it follows its mode like any 1-1 chat (Cloud is a separate thread)", async () => {
  const s = await setup(true);
  try {
    setPolicy(s.db, OWN_ID, { mode: "auto_send" });
    const r = await s.send(OWN_ID, { origin: "mcp" });
    assert.equal(r.status, "sent", r.reason ?? "");
    assert.doesNotMatch(r.reason ?? "", /Cloud/);
  } finally {
    s.done();
  }
});

test("Zano-relay's own notices (origin system) reach the linked Cloud thread with sending OFF and whatever its mode or hidden flag; any other target is refused", async () => {
  // FRIEND_A's chat stands in for the linked "Cloud của tôi" thread
  const s = await setup(false, FRIEND_A);
  try {
    for (const change of [{ mode: "blocked" as const }, { mode: "draft_only" as const }, { mode: null, isHiddenFromMcp: true }]) {
      setPolicy(s.db, FRIEND_A, change);
      const r = await s.send(FRIEND_A, { origin: "system" });
      assert.equal(r.status, "sent", `${JSON.stringify(change)}: ${r.reason ?? ""}`);
      assert.equal(s.origin(r.attemptId), "system");
    }
    // an agent is still refused there (sending OFF)
    assert.equal((await s.send(FRIEND_A, { origin: "mcp" })).status, "refused");
    // a system send anywhere else is refused, even to a Cho phép conversation
    setPolicy(s.db, FRIEND_B, { mode: "auto_send" });
    const other = await s.send(FRIEND_B, { origin: "system" });
    assert.equal(other.status, "refused");
    assert.match(other.reason ?? "", /Cloud của tôi/);
    assert.equal(s.origin(other.attemptId), "system");
    assert.equal(s.client.count("sendMessage"), 3);
  } finally {
    s.done();
  }
});

test("without a linked Cloud thread every system send is refused, with sending ON and a Cho phép target", async () => {
  const s = await setup(true);
  try {
    setPolicy(s.db, FRIEND_A, { mode: "auto_send" });
    const r = await s.send(FRIEND_A, { origin: "system" });
    assert.equal(r.status, "refused");
    assert.match(r.reason ?? "", /Cloud của tôi/);
    assert.equal(s.client.count("sendMessage"), 0);
  } finally {
    s.done();
  }
});

test("the owner answering ok in Cloud (origin owner_zalo) is treated like owner_ui: it passes the switch and Chỉ nháp, but Chặn refuses it", async () => {
  const s = await setup(false);
  try {
    // sending OFF and the default Chỉ nháp: the agent is refused, both owner origins go out
    assert.equal((await s.send(FRIEND_A, { origin: "mcp" })).status, "refused");
    for (const origin of ["owner_ui", "owner_zalo"] as const) {
      const r = await s.send(FRIEND_A, { origin });
      assert.equal(r.status, "sent", `${origin}: ${r.reason ?? ""}`);
      assert.equal(s.origin(r.attemptId), origin);
    }
    // hidden from agents only: the owner still sends
    setPolicy(s.db, FRIEND_A, { isHiddenFromMcp: true });
    assert.equal((await s.send(FRIEND_A, { origin: "owner_zalo" })).status, "sent");
    setPolicy(s.db, FRIEND_A, { mode: "blocked", isHiddenFromMcp: false });
    for (const origin of ["owner_ui", "owner_zalo"] as const) {
      const r = await s.send(FRIEND_A, { origin });
      assert.equal(r.status, "refused", origin);
      assert.match(r.reason ?? "", /Chặn/, origin);
    }
    assert.equal(s.client.count("sendMessage"), 3);
  } finally {
    s.done();
  }
});
