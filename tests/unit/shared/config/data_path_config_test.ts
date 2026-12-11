import { test } from "node:test";
import assert from "node:assert/strict";
import { DataPathConfig } from "../../../../src/shared/config/data_path_config.ts";

const { chooseDataDir } = DataPathConfig;
const base = { cwd: "/work", home: "/home/u" };

test("one data-dir rule: --data-dir > $ZANO_RELAY_DATA_DIR > config data_dir > per-user default (review round 2, important 4)", () => {
  const env = { ZANO_RELAY_DATA_DIR: "~/env-data" };
  assert.deepEqual(chooseDataDir({ ...base, flag: "flag-data", env, configDataDir: "/cfg/data" }), { dataDir: "/work/flag-data", source: "flag" });
  assert.deepEqual(chooseDataDir({ ...base, env, configDataDir: "/cfg/data" }), { dataDir: "/home/u/env-data", source: "env" });
  assert.deepEqual(chooseDataDir({ ...base, env: {}, configDataDir: "/cfg/data" }), { dataDir: "/cfg/data", source: "config" });
  assert.deepEqual(chooseDataDir({ ...base, env: {} }), { dataDir: "/home/u/.local/share/zano-relay", source: "default" });
  // an empty env value is "not set", like an unset variable
  assert.equal(chooseDataDir({ ...base, env: { ZANO_RELAY_DATA_DIR: "" } }).source, "default");
});

test("the files inside a data dir", () => {
  assert.deepEqual(DataPathConfig.pathsFor("/d"), { dataDir: "/d", dbFile: "/d/zano-relay.db", sessionFile: "/d/session.json", qrFile: "/d/qr.png" });
});
