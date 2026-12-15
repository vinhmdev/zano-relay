import { test } from "node:test";
import assert from "node:assert/strict";
import { JsoncEditService } from "../../../../../../src/domains/integration/agent_apps/services/jsonc_edit_service.ts";

const { parse, setEntry, removeEntry } = JsoncEditService;
const ENTRY = { command: "npx", args: ["-y", "x"], env: { PATH: "/a:/b" } };

test("a new entry is added after the others; every other byte stays (indent by tab, comments, CRLF)", () => {
  const before = "{\n\t// my servers\n\t\"servers\": {\n\t\t\"git\": { \"command\": \"uvx\" } // keep\n\t},\n\t\"inputs\": [],\n}\n";
  const after = setEntry(before, true, "servers", "zano-relay", ENTRY);
  assert.equal(after, "{\n\t// my servers\n\t\"servers\": {\n\t\t\"git\": { \"command\": \"uvx\" }, // keep\n"
    + "\t\t\"zano-relay\": {\n\t\t\t\"command\": \"npx\",\n\t\t\t\"args\": [\"-y\", \"x\"],\n\t\t\t\"env\": { \"PATH\": \"/a:/b\" }\n\t\t}\n\t},\n\t\"inputs\": [],\n}\n");
  assert.equal(removeEntry(after, true, "servers", "zano-relay"), before, "removing it gives the file back");

  const crlf = setEntry("{\r\n  \"mcpServers\": {\r\n    \"a\": {}\r\n  }\r\n}\r\n", false, "mcpServers", "b", { command: "npx" });
  assert.equal(crlf, "{\r\n  \"mcpServers\": {\r\n    \"a\": {},\r\n    \"b\": { \"command\": \"npx\" }\r\n  }\r\n}\r\n");
});

test("empty file, empty object, missing key and one-line files all end as valid JSON with the entry", () => {
  const cases = ["", "  \n", "{}", "{ }", "{\n}\n", "{\"a\":1}", "{\"mcpServers\":{}}", "{\"mcpServers\":{\"a\":{\"command\":\"x\"}},\"z\":[1,{\"b\":null}]}", "{\n    \"theme\": \"dark\"\n}"];
  for (const text of cases) {
    const after = setEntry(text, false, "mcpServers", "zano-relay", ENTRY);
    const was = (text.trim() === "" ? {} : JSON.parse(text)) as { mcpServers?: object };
    assert.deepEqual(JSON.parse(after), { ...was, mcpServers: { ...was.mcpServers, "zano-relay": ENTRY } }, text);
    assert.deepEqual(JSON.parse(removeEntry(after, false, "mcpServers", "zano-relay")), { ...was, mcpServers: was.mcpServers ?? {} }, text);
  }
});

test("replace and remove touch one entry wherever it sits; strings with braces, quotes and comment marks are not code", () => {
  const text = "{\n  \"mcpServers\": {\n    \"first\": { \"args\": [\"// no \\\" { , }\"] },\n    \"mid\": { \"command\": \"old\" },\n    \"last\": { \"url\": \"http://x/*y*/\" }\n  }\n}";
  const value = JSON.parse(text) as { mcpServers: Record<string, unknown> };
  for (const name of ["first", "mid", "last"]) {
    const kept = Object.fromEntries(Object.entries(value.mcpServers).filter(([n]) => n !== name));
    assert.deepEqual(JSON.parse(removeEntry(text, false, "mcpServers", name)), { mcpServers: kept }, name);
    assert.deepEqual(JSON.parse(setEntry(text, false, "mcpServers", name, ENTRY)), { mcpServers: { ...value.mcpServers, [name]: ENTRY } }, name);
  }
  assert.equal(removeEntry(text, false, "mcpServers", "nope"), text);
});

test("what is not plain JSON, or is ambiguous, is refused rather than guessed", () => {
  for (const bad of ["{", "{\"a\":1,}", "{\"a\":1} x", "{// c\n}", "{\"a\" 1}", "[1 2]", "{\"a\":\"line\nbreak\"}", "{'a':1}", "{\"a\":01}", "[".repeat(500)]) assert.throws(() => parse(bad, false), SyntaxError, bad.slice(0, 20));
  assert.throws(() => parse("{ /* never closed", true), SyntaxError);
  assert.throws(() => setEntry("{\"mcpServers\":{\"a\":1,\"a\":2}}", false, "mcpServers", "a", 1), /hai lần/);
  assert.throws(() => setEntry("[]", false, "mcpServers", "a", 1), SyntaxError);
  assert.throws(() => setEntry("{\"mcpServers\":[]}", false, "mcpServers", "a", 1), SyntaxError);
  assert.equal(Object.getPrototypeOf(parse("{\"__proto__\":{\"x\":1}}", false).value), Object.prototype, "__proto__ is plain data");
});
