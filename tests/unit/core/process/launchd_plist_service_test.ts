import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LaunchdPlistService } from "../../../../src/core/process/launchd_plist_service.ts";

const spec = {
  label: "local.zano-relay.test.plist",
  programArguments: ["/Users/u/.nvm/versions/node/v24/bin/node", "/Users/u/Library/Application Support/zano-relay/runtime/0.1.0-abc/dist/cli.js", "--instance", "a&b<c>", "daemon", "--launchd"],
  workingDirectory: "/Users/u/Library/Application Support/zano-relay/runtime/0.1.0-abc",
  environment: { PATH: "/Users/u/.nvm/versions/node/v24/bin:/usr/bin:/bin" },
  logFile: "/Users/u/Library/Logs/zano-relay/daemon.log",
};

test("render: RunAtLoad, KeepAlive only after a non-zero exit, throttle, background, umask 077, one log; values XML-escaped", () => {
  const xml = LaunchdPlistService.render(spec);
  assert.match(xml, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(xml, /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/);
  assert.match(xml, /<key>ThrottleInterval<\/key>\s*<integer>60<\/integer>/);
  assert.match(xml, /<key>Umask<\/key>\s*<integer>63<\/integer>/);
  assert.match(xml, /<string>a&amp;b&lt;c&gt;<\/string>/);
  assert.equal(xml.match(/daemon\.log/g)?.length, 2, "stdout and stderr in one file");
  assert.doesNotMatch(xml, /Desktop/);
});

test("programArgumentsOf reads back exactly what render wrote; null without a ProgramArguments array", () => {
  assert.deepEqual(LaunchdPlistService.programArgumentsOf(LaunchdPlistService.render(spec)), spec.programArguments);
  assert.equal(LaunchdPlistService.programArgumentsOf("<plist><dict></dict></plist>"), null);
});

test("plutil accepts the rendered plist (macOS only)", { skip: process.platform !== "darwin" ? "plutil is macOS-only" : false }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zr-plist-"));
  try {
    const file = path.join(dir, "x.plist");
    fs.writeFileSync(file, LaunchdPlistService.render(spec));
    assert.match(execFileSync("plutil", ["-lint", file], { encoding: "utf8" }), /OK/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
