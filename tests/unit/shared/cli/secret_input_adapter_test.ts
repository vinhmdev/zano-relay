import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { SecretInputAdapter } from "../../../../src/shared/cli/secret_input_adapter.ts";

const streams = (isTTY: boolean) => {
  const input = Object.assign(new PassThrough(), { isTTY, setRawMode: () => undefined });
  const output = Object.assign(new PassThrough(), { isTTY });
  const shown: string[] = [];
  output.on("data", (c: Buffer) => shown.push(c.toString("utf8")));
  const read = () => SecretInputAdapter.readSecret("Dán URL: ", input as unknown as NodeJS.ReadStream, output as unknown as NodeJS.WriteStream);
  return { input, shown, read };
};

test("at a terminal the prompt is shown and the typed secret is not echoed", async () => {
  const s = streams(true);
  const answer = s.read();
  s.input.write("https://a.example/S3CRET\r");
  assert.equal(await answer, "https://a.example/S3CRET");
  assert.match(s.shown.join(""), /^Dán URL: /);
  assert.doesNotMatch(s.shown.join(""), /S3CRET/);
});

test("from a pipe: the first line, with no prompt; an empty pipe gives an empty answer", async () => {
  const s = streams(false);
  const answer = s.read();
  s.input.end("  https://a.example/S3CRET  \nrest\n");
  assert.equal(await answer, "https://a.example/S3CRET");
  assert.deepEqual(s.shown, []);
  const empty = streams(false);
  const none = empty.read();
  empty.input.end();
  assert.equal(await none, "");
});
