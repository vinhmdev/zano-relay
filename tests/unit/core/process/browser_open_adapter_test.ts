import { test } from "node:test";
import assert from "node:assert/strict";
import { BrowserOpenAdapter, type OpenRunner } from "../../../../src/core/process/browser_open_adapter.ts";

test("openUrl passes the URL as one argument to `open` (macOS) or `xdg-open`, never through a shell", async () => {
  const calls: Array<[string, string[]]> = [];
  const run: OpenRunner = async (program, args) => {
    calls.push([program, args]);
    return 0;
  };
  const url = "http://127.0.0.1:5555/#ticket=abc;rm -rf ~";
  assert.equal(await BrowserOpenAdapter.openUrl(url, run, "darwin"), true);
  assert.equal(await BrowserOpenAdapter.openUrl(url, run, "linux"), true);
  assert.deepEqual(calls, [["open", [url]], ["xdg-open", [url]]]);
  assert.equal(await BrowserOpenAdapter.openUrl(url, async () => 1, "darwin"), false);
  assert.equal(await BrowserOpenAdapter.openUrl(url, async () => { throw new Error("ENOENT"); }, "darwin"), false);
});
