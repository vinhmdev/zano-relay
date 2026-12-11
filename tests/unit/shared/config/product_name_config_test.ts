import { test } from "node:test";
import assert from "node:assert/strict";
import { ProductNameConfig } from "../../../../src/shared/config/product_name_config.ts";

const { readEnv, envName } = ProductNameConfig;

test("environment: only ZANO_RELAY_<key> is read; empty counts as not set (ADR-0006)", () => {
  assert.equal(envName("HTTP_TOKEN"), "ZANO_RELAY_HTTP_TOKEN");
  assert.equal(readEnv({ ZANO_RELAY_CONFIG: "/new" }, "CONFIG"), "/new");
  assert.equal(readEnv({ ZANO_RELAY_DATA_DIR: "" }, "DATA_DIR"), undefined);
  // a variable under any other prefix is never read
  assert.equal(readEnv({ OTHER_APP_DATA_DIR: "/other" }, "DATA_DIR"), undefined);
});

test("QA F3: advice commands carry --instance <name> for a named instance only", () => {
  const { cliCommand } = ProductNameConfig;
  assert.equal(cliCommand("db:migrate", { name: "default", isDefault: true }), "npx github:vinhmdev/zano-relay db:migrate");
  assert.equal(cliCommand("mcp --read-only", { name: "work", isDefault: false }), "npx github:vinhmdev/zano-relay --instance work mcp --read-only");
});
