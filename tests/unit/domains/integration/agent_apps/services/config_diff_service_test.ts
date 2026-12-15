import { test } from "node:test";
import assert from "node:assert/strict";
import { ConfigDiffService } from "../../../../../../src/domains/integration/agent_apps/services/config_diff_service.ts";
import { JsoncEditService } from "../../../../../../src/domains/integration/agent_apps/services/jsonc_edit_service.ts";

const OURS = { command: "npx", args: ["-y", "github:vinhmdev/zano-relay", "--instance", "default", "mcp"] };
const diff = (a: string | null, b: string, isJsonc = false) => ConfigDiffService.unified("/h/mcp.json", { text: a }, { text: b }, isJsonc, "mcpServers");
const pretty = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

test("a new file is all plus lines from /dev/null; equal texts give no diff", () => {
  const text = JsoncEditService.setEntry("", false, "mcpServers", "zano-relay", OURS);
  assert.equal(diff(null, text), ["--- /dev/null", "+++ /h/mcp.json", "@@ -0,0 +1,8 @@", ...text.trimEnd().split("\n").map((l) => `+${l}`)].join("\n"));
  assert.equal(diff(text, text), "");
});

test("the diff around our entry hides every value of other servers and every comment, minified files too", () => {
  const before = "{\n  \"mcpServers\": {\n    \"other\": { // SECRET-comment\n      \"args\": [\"--key=SECRET-arg\"],\n      \"env\": { \"API_KEY\": \"SECRET-env\" }\n    }\n  }\n}\n";
  const shown = diff(before, JsoncEditService.setEntry(before, true, "mcpServers", "zano-relay", OURS), true);
  assert.doesNotMatch(shown, /SECRET/);
  assert.match(shown, /"API_KEY": "…"/);
  assert.match(shown, /^\+ {4}"zano-relay": \{$/m);
  assert.match(shown, /"--instance", "default", "mcp"/);

  const minified = JSON.stringify({ mcpServers: { other: { env: { K: `SECRET${"x".repeat(600)}` } } } });
  const compact = diff(minified, JsoncEditService.setEntry(minified, false, "mcpServers", "zano-relay", OURS));
  assert.doesNotMatch(compact, /SECRET/);
  assert.match(compact, /^\+ {4}"zano-relay": \{$/m);
});

test("our own token is masked; extra env and header values of our entry are hidden; a same-named foreign entry shows nothing", () => {
  const http = { url: "http://127.0.0.1:8765/mcp", headers: { Authorization: "Bearer zr_0123456789abcdef9f2c", "X-Other": "SECRET-h" }, env: { PATH: "/bin", MINE: "SECRET-e" } };
  const shown = diff(null, pretty({ mcpServers: { "zano-relay": http } }));
  assert.match(shown, /"Bearer zr_…9f2c"/);
  assert.match(shown, /"PATH": "\/bin"/);
  assert.doesNotMatch(shown, /SECRET|0123456789/);
  assert.doesNotMatch(diff(null, pretty({ mcpServers: { "zano-relay": { command: "uvx", args: ["SECRET"] } } })), /SECRET/);
});

test("a restore that changes another server's value shows the line as changed, value hidden; a broken old file shows only its size", () => {
  const side = (k: string) => pretty({ mcpServers: { a: { env: { K: k } } }, tail: [1, 2, 3, 4, 5, 6, 7, 8, 9] });
  const shown = diff(side("SECRET-1"), side("SECRET-2"));
  assert.match(shown, /^- +"K": "…"\n\+ +"K": "…"$/m);
  assert.equal(shown.match(/^@@/gm)?.length, 1);
  const broken = diff("{ \"key\": \"SECRET\n oops", side("x"));
  assert.doesNotMatch(broken, /SECRET|oops/);
  assert.match(broken, /^-…\n-…\n\+\{$/m);
});
