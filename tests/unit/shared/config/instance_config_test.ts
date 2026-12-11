import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_HTTP_PORT, DEFAULT_INSTANCE, DEFAULT_LAUNCHD_LABEL, InstanceConfig } from "../../../../src/shared/config/instance_config.ts";

const { nameProblem, chooseInstanceName, layoutFor, instanceRoots } = InstanceConfig;
const home = "/Users/someone";
const ENV_INSTANCE = "ZANO_RELAY_INSTANCE";

test("instance names: lowercase letters, digits and dashes, 1–31 chars, starting with a letter or digit", () => {
  for (const ok of ["default", "work", "a", "0", "cong-viec", "acc-2", "x".repeat(31)]) assert.equal(nameProblem(ok), null, ok);
  for (const bad of ["", "Work", "-work", "work_2", "wörk", "a b", "../x", "x/y", "x".repeat(32), "work.", "a\n"]) {
    assert.match(nameProblem(bad) ?? "", /không hợp lệ/, JSON.stringify(bad));
  }
});

test("`daemon` is reserved for the default instance's launchd job", () => {
  assert.match(nameProblem("daemon") ?? "", /giữ lại.*instance mặc định/);
});

test("instance precedence: --instance > $ZANO_RELAY_INSTANCE > default (empty values do not count)", () => {
  assert.deepEqual(chooseInstanceName("a", { [ENV_INSTANCE]: "b" }), { name: "a", source: "flag" });
  assert.deepEqual(chooseInstanceName(undefined, { [ENV_INSTANCE]: "b" }), { name: "b", source: "env" });
  assert.deepEqual(chooseInstanceName("", { [ENV_INSTANCE]: "" }), { name: DEFAULT_INSTANCE, source: "default" });
  assert.deepEqual(chooseInstanceName(undefined, {}), { name: "default", source: "default" });
});

test("the default instance resolves to the zano-relay paths, label and port (ADR-0006 pin)", () => {
  assert.deepEqual(layoutFor("default", home), {
    name: "default",
    isDefault: true,
    configFile: "/Users/someone/.config/zano-relay/config.yaml",
    dataDir: "/Users/someone/.local/share/zano-relay",
    launchdLabel: "local.zano-relay.daemon",
    logDir: "/Users/someone/Library/Logs/zano-relay",
  });
  assert.equal(DEFAULT_LAUNCHD_LABEL, "local.zano-relay.daemon");
  assert.equal(DEFAULT_HTTP_PORT, 8765);
});

test("a named instance gets its own config, data dir, launchd label and log dir, under the new name zano-relay", () => {
  assert.deepEqual(layoutFor("work", home), {
    name: "work",
    isDefault: false,
    configFile: "/Users/someone/.config/zano-relay/instances/work/config.yaml",
    dataDir: "/Users/someone/.local/share/zano-relay/instances/work",
    launchdLabel: "local.zano-relay.work",
    logDir: "/Users/someone/Library/Logs/zano-relay/instances/work",
  });
  // two names never share anything
  const a = layoutFor("a", home);
  const b = layoutFor("b", home);
  for (const k of ["configFile", "dataDir", "launchdLabel", "logDir"] as const) assert.notEqual(a[k], b[k], k);
  assert.deepEqual(instanceRoots(home), {
    configRoot: "/Users/someone/.config/zano-relay/instances",
    dataRoot: "/Users/someone/.local/share/zano-relay/instances",
    logRoot: "/Users/someone/Library/Logs/zano-relay/instances",
  });
});
