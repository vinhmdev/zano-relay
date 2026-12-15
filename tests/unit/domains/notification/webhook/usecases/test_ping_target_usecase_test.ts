import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ManagePingTargetsUseCase } from "../../../../../../src/domains/notification/webhook/usecases/manage_ping_targets_usecase.ts";
import { TestPingTargetUseCase } from "../../../../../../src/domains/notification/webhook/usecases/test_ping_target_usecase.ts";
import { AppConfig } from "../../../../../../src/shared/config/app_config.ts";
import { memoryDb } from "../../../../../support/database_fixture.ts";
import { isolatedHome, writeConfig } from "../../../../../support/home_fixture.ts";

const { home } = isolatedHome();
const CONFIG_DIR = path.join(home, ".config", "zano-relay");
writeConfig(path.join(CONFIG_DIR, "config.yaml"), "");

/** One stored target, and a test of it during which `meanwhile` happens. */
async function testWhile(meanwhile: (targets: ManagePingTargetsUseCase, targetId: string) => void) {
  fs.rmSync(path.join(CONFIG_DIR, "webhook_targets.json"), { force: true });
  const db = memoryDb();
  const settings = AppConfig.loadAppConfig({}).notify;
  const targets = new ManagePingTargetsUseCase(db, settings);
  const { targetId } = targets.add({ kind: "custom", label: "A", url: "https://old.example/hook", events: ["zalo.messages"], isEnabled: true });
  const result = await TestPingTargetUseCase.execute(db, settings, "default", targetId, {
    fetch: async (url) => {
      assert.equal(String(url), "https://old.example/hook");
      meanwhile(targets, targetId);
      return new Response("", { status: 200 });
    },
  });
  return { result, stored: targets.list().items };
}

test("a result is dropped when the target got another URL while the test ran: it says nothing about the new one", async () => {
  const { result, stored } = await testWhile((targets, id) => targets.update(id, 1, { url: "https://new.example/hook" }));
  assert.equal(result.isOk, true, "the caller still hears what the old address answered");
  assert.deepEqual([stored[0]?.version, stored[0]?.lastTest], [2, null]);
});

test("a result is kept when only another field changed meanwhile, and a target deleted meanwhile does not come back", async () => {
  const renamed = await testWhile((targets, id) => targets.update(id, 1, { label: "B" }));
  assert.deepEqual([renamed.stored[0]?.label, renamed.stored[0]?.lastTest?.isOk], ["B", true]);
  assert.deepEqual((await testWhile((targets, id) => targets.remove(id, 1))).stored, []);
});
