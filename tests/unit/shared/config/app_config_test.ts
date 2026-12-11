import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { SecretRedactionService } from "../../../../src/core/logging/secret_redaction_service.ts";
import { AppConfig, ConfigError, MIN_DELAY_MS } from "../../../../src/shared/config/app_config.ts";
import { isolatedHome, writeConfig } from "../../../support/home_fixture.ts";

const { home } = isolatedHome();
const { loadAppConfig, configPath, writeExampleConfig, exampleConfigYaml } = AppConfig;
const defaultFile = path.join(home, ".config", "zano-relay", "config.yaml");
const env = (extra: Record<string, string> = {}) => ({ env: { ...extra }, home, cwd: home });

test("no config file: safe defaults (sending off, dry-run, no HTTP, data in the per-user dir, never ./data)", () => {
  const c = loadAppConfig({}, env());
  assert.equal(c.source.loaded, false);
  assert.equal(c.source.path, defaultFile);
  assert.equal(c.send.enabled, false);
  assert.equal(c.send.dryRun, true);
  assert.deepEqual(c.send.allowlist, []);
  assert.equal(c.http.enabled, false);
  assert.equal(c.http.host, "127.0.0.1");
  const perUser = path.join(home, ".local", "share", "zano-relay");
  assert.equal(c.paths.dataDir, perUser);
  assert.equal(c.paths.mediaDir, path.join(perUser, "media"));
  assert.equal(c.source.dataDir, "default");
  // the same data dir from any working directory (review important 4, revised)
  assert.equal(loadAppConfig({}, { env: {}, home, cwd: "/tmp" }).paths.dataDir, perUser);
  assert.equal(c.pacing.minDelayMs, MIN_DELAY_MS);
  assert.deepEqual(c.sync, { enabled: true, intervalMs: 6 * 3_600_000, scopes: ["contacts", "groups", "group_history"], maxPagesPerGroup: 20 });
  assert.equal(c.listener.catchUp, true);
  assert.equal(c.listener.stableMs, 60_000, "a connection counts as working after 60 s (listener.stable_seconds)");
  // dlfl.vn: files from file-stal-*.dlfl.vn, verified on live traffic on 2026-12-09
  assert.deepEqual(c.media.allowedHosts, ["zdn.vn", "zadn.vn", "dlfl.vn"]);
});

test("precedence: CLI flag > env > config file > default", () => {
  const file = writeConfig(path.join(home, "p", "config.yaml"), [
    "data_dir: ./from-file",
    "http:",
    "  port: 9001",
    `  token: "${"f".repeat(40)}"`,
    "pacing:",
    "  min_delay_ms: 2000",
  ].join("\n"));
  const fromFile = loadAppConfig({ config: file }, env());
  assert.equal(fromFile.paths.dataDir, path.join(home, "p", "from-file"), "relative to the config file's folder");
  assert.equal(fromFile.http.port, 9001);
  assert.equal(fromFile.pacing.minDelayMs, 2000);

  const fromEnv = loadAppConfig({ config: file }, env({ ZANO_RELAY_DATA_DIR: "/tmp/env-data", ZANO_RELAY_HTTP_PORT: "9002", ZANO_RELAY_HTTP_TOKEN: "e".repeat(40) }));
  assert.equal(fromEnv.paths.dataDir, "/tmp/env-data");
  assert.equal(fromEnv.http.port, 9002);
  assert.equal(fromEnv.http.token, "e".repeat(40));

  const fromFlag = loadAppConfig({ config: file, dataDir: "/tmp/flag-data", port: 9003, http: true }, env({ ZANO_RELAY_DATA_DIR: "/tmp/env-data", ZANO_RELAY_HTTP_PORT: "9002" }));
  assert.equal(fromFlag.paths.dataDir, "/tmp/flag-data");
  assert.equal(fromFlag.http.port, 9003);
  assert.equal(fromFlag.http.enabled, true);

  // $ZANO_RELAY_CONFIG picks the file when --config is absent
  assert.equal(configPath({}, env({ ZANO_RELAY_CONFIG: file })).path, file);
});

test("every ZANO_RELAY_* setting is read from the environment; a non-integer port is refused", () => {
  const file = writeConfig(path.join(home, "envnames", "config.yaml"), "http:\n  port: 9001\n");
  const c = loadAppConfig({}, env({
    ZANO_RELAY_CONFIG: file, ZANO_RELAY_DATA_DIR: "/tmp/env-data", ZANO_RELAY_MEDIA_DIR: "/tmp/env-media",
    ZANO_RELAY_HTTP_PORT: "9004", ZANO_RELAY_HTTP_TOKEN: "o".repeat(40), ZANO_RELAY_DELAY_MS: "2500",
  }));
  assert.equal(c.source.path, file);
  assert.equal(c.paths.dataDir, "/tmp/env-data");
  assert.equal(c.paths.mediaDir, "/tmp/env-media");
  assert.equal(c.http.port, 9004);
  assert.equal(c.http.token, "o".repeat(40));
  assert.equal(c.pacing.minDelayMs, 2500);
  assert.throws(() => loadAppConfig({}, env({ ZANO_RELAY_HTTP_PORT: "x" })), /\$ZANO_RELAY_HTTP_PORT phải là số nguyên/);
});

test("pacing never goes below 1.5 s, whatever the env says", () => {
  assert.equal(loadAppConfig({}, env({ ZANO_RELAY_DELAY_MS: "100" })).pacing.minDelayMs, MIN_DELAY_MS);
  const file = writeConfig(path.join(home, "low", "config.yaml"), "pacing:\n  min_delay_ms: 200\n");
  assert.throws(() => loadAppConfig({ config: file }, env()), ConfigError);
});

test("a config file readable by others is refused with a chmod hint", () => {
  const file = writeConfig(path.join(home, "loose", "config.yaml"), "send:\n  enabled: false\n");
  fs.chmodSync(file, 0o644);
  assert.throws(() => loadAppConfig({ config: file }, env()), (err: Error) => err instanceof ConfigError && /chmod 600/.test(err.message));
});

test("unknown keys, bad values and an explicit missing file are errors", () => {
  const typo = writeConfig(path.join(home, "typo", "config.yaml"), "send:\n  enable: true\n");
  assert.throws(() => loadAppConfig({ config: typo }, env()), ConfigError);
  const shortToken = writeConfig(path.join(home, "tok", "config.yaml"), 'http:\n  token: "short"\n');
  assert.throws(() => loadAppConfig({ config: shortToken }, env()), ConfigError);
  const badInterval = writeConfig(path.join(home, "int", "config.yaml"), "sync:\n  interval_minutes: 1\n");
  assert.throws(() => loadAppConfig({ config: badInterval }, env()), ConfigError);
  assert.throws(() => loadAppConfig({ config: path.join(home, "nope.yaml") }, env()), /Không tìm thấy/);
  // media.allowed_hosts: domain names only, never empty (review plausible 2)
  const hosts = writeConfig(path.join(home, "hosts", "config.yaml"), "media:\n  allowed_hosts: [zdn.vn, cdn.example.com]\n");
  assert.deepEqual(loadAppConfig({ config: hosts }, env()).media.allowedHosts, ["zdn.vn", "cdn.example.com"]);
  for (const bad of ["[]", '["https://zdn.vn"]', '["10.0.0.1"]', '["*.zdn.vn"]']) {
    const f = writeConfig(path.join(home, "hosts-bad", "config.yaml"), `media:\n  allowed_hosts: ${bad}\n`);
    assert.throws(() => loadAppConfig({ config: f }, env()), ConfigError, bad);
  }
});

test("init-config writes a 0600 commented example in a new 0700 dir and never overwrites without --force", () => {
  const dataDir = path.join(home, ".local", "share", "zano-relay");
  const res = writeExampleConfig(defaultFile, dataDir);
  assert.equal(res.overwritten, false);
  assert.equal(fs.statSync(defaultFile).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(defaultFile)).mode & 0o777, 0o700);
  const first = fs.readFileSync(defaultFile, "utf8");
  assert.throws(() => writeExampleConfig(defaultFile, dataDir), ConfigError);
  assert.equal(fs.readFileSync(defaultFile, "utf8"), first);
  assert.equal(writeExampleConfig(defaultFile, dataDir, true).overwritten, true);
  assert.notEqual(fs.readFileSync(defaultFile, "utf8"), first, "a fresh random token each time");
  // the example itself is valid and keeps sending off
  const c = loadAppConfig({}, env());
  assert.equal(c.source.loaded, true);
  assert.equal(c.send.enabled, false);
  assert.equal(c.http.token?.length, 43);
  // data_dir is written out (absolute), not left to a default
  assert.match(fs.readFileSync(defaultFile, "utf8"), new RegExp(`^data_dir: "${dataDir}"$`, "m"));
  assert.equal(c.paths.dataDir, dataDir);
  assert.equal(c.source.dataDir, "config");
});

test("the example config parses and documents every section", () => {
  const yaml = exampleConfigYaml("/abs/data", "x".repeat(40));
  for (const section of ["media:", "send:", "pacing:", "listener:", "sync:", "http:", "notify:"]) assert.ok(yaml.includes(`\n${section}`), section);
  // the webhook is off in the example, and the example's notify section is the default
  assert.deepEqual((YAML.parse(yaml) as { notify: Record<string, unknown> }).notify, {
    webhook_url: "", include_self: false, debounce_seconds: 20, conversations: "all", timeout_seconds: 10, max_attempts: 20, max_age_hours: 24,
  });
  // the example writes out the same media hosts as the built-in default (asserted in the first test)
  const parsed = YAML.parse(yaml) as { media: { allowed_hosts: string[] } };
  assert.deepEqual(parsed.media.allowed_hosts, ["zdn.vn", "zadn.vn", "dlfl.vn"]);
});

test("every config key named in the docs exists in the schema (review important 6)", () => {
  const keys = new Set(AppConfig.configKeys());
  for (const k of ["send.per_minute", "send.per_hour", "media.allowed_hosts", "pacing.min_delay_ms", "http.token", "data_dir"]) assert.ok(keys.has(k), k);
  const repo = path.resolve(import.meta.dirname, "../../../..");
  const docs = ["README.md", ...fs.readdirSync(path.join(repo, "docs")).filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`),
    ...fs.readdirSync(path.join(repo, "docs/decisions")).map((f) => `docs/decisions/${f}`),
    ...fs.readdirSync(path.join(repo, "migrations")).map((f) => `migrations/${f}`)];
  const unknown: string[] = [];
  const sections = [...keys].filter((k) => !k.includes(".")).join("|");
  for (const doc of docs) {
    const text = fs.readFileSync(path.join(repo, doc), "utf8");
    // `section.key` in backticks (not code like `listener.requestOldMessages(...)`)
    for (const m of text.matchAll(new RegExp(`\`((?:${sections})\\.[a-z_]+(?:\\.[a-z_]+)*)(?::[^\`]*)?\``, "g"))) {
      if (!keys.has(m[1] ?? "")) unknown.push(`${doc}: ${m[1]}`);
    }
    // keys of ```yaml blocks
    for (const block of text.matchAll(/```yaml\n([\s\S]*?)```/g)) {
      const walk = (o: unknown, prefix: string): void => {
        if (!o || typeof o !== "object" || Array.isArray(o)) return;
        for (const [k, v] of Object.entries(o)) {
          if (!keys.has(prefix + k)) unknown.push(`${doc} (yaml): ${prefix + k}`);
          walk(v, `${prefix}${k}.`);
        }
      };
      walk(YAML.parse(block[1] ?? ""), "");
    }
  }
  assert.deepEqual(unknown, []);
});

test("notify: off by default; settings resolved in ms; the URL is a secret registered for redaction", () => {
  const c = loadAppConfig({}, env());
  assert.deepEqual(c.notify, {
    webhookUrl: null, includeSelf: false, debounceMs: 20_000, maxWaitMs: 40_000, conversations: "all",
    timeoutMs: 10_000, maxAttempts: 20, maxAgeMs: 24 * 3_600_000,
  });
  const url = "https://orca.example.com/hooks/whk_CFGS3CRET0123456789";
  const file = writeConfig(path.join(home, "n", "config.yaml"), [
    "notify:",
    `  webhook_url: "${url}"`,
    "  include_self: true",
    "  debounce_seconds: 30",
    '  conversations: ["4001000000000000501", " 7001000000000000101 ", "4001000000000000501"]',
    "  timeout_seconds: 5",
  ].join("\n"));
  const n = loadAppConfig({ config: file }, env()).notify;
  assert.equal(n.webhookUrl, url);
  assert.equal(n.includeSelf, true);
  assert.equal(n.debounceMs, 30_000);
  assert.equal(n.maxWaitMs, 60_000);
  assert.deepEqual(n.conversations, ["4001000000000000501", "7001000000000000101"], "trimmed, deduplicated");
  assert.equal(n.timeoutMs, 5000);
  // loading registered it: from now on any text containing it is masked
  assert.equal(SecretRedactionService.redactText(`cannot POST ${url}`), "cannot POST https://orca.example.com/[REDACTED]");
  // an empty or null URL is off
  for (const v of ['""', "", "null"]) {
    writeConfig(file, `notify:\n  webhook_url: ${v}\n`);
    assert.equal(loadAppConfig({ config: file }, env()).notify.webhookUrl, null, v);
  }
});

test("notify.webhook_url: https, or http to loopback only; refused values never appear in the error (exit 78)", () => {
  const file = path.join(home, "s", "config.yaml");
  const accepted = ["https://hooks.example.com/x/S3CRETa", "http://127.0.0.1:8080/S3CRETb", "http://localhost/S3CRETc", "http://[::1]:9/S3CRETd"];
  for (const url of accepted) {
    writeConfig(file, `notify:\n  webhook_url: "${url}"\n`);
    assert.equal(loadAppConfig({ config: file }, env()).notify.webhookUrl, url);
  }
  const refused = ["http://hooks.example.com/S3CRETe", "http://192.168.1.10/S3CRETf", "ftp://127.0.0.1/S3CRETg", "file:///etc/S3CRETh", "S3CRETi not a url", "http://127.0.0.1.evil.example/S3CRETj"];
  for (const url of refused) {
    writeConfig(file, `notify:\n  webhook_url: "${url}"\n`);
    assert.throws(() => loadAppConfig({ config: file }, env()), (err: unknown) => {
      assert.ok(err instanceof ConfigError, url);
      assert.match(err.message, /notify\.webhook_url/);
      assert.doesNotMatch(err.message, /S3CRET/, "the value is never echoed");
      return true;
    });
  }
  // other notify keys are validated too; names are not thread ids; no env override exists
  for (const bad of ["  debounce_seconds: 1", "  debounce_seconds: 601", '  conversations: ["Gia đình"]', "  conversations: []", "  timeout_seconds: 0", "  max_attempts: 0", "  nope: 1"]) {
    writeConfig(file, `notify:\n${bad}\n`);
    assert.throws(() => loadAppConfig({ config: file }, env()), ConfigError, bad);
  }
  writeConfig(file, "");
  assert.equal(loadAppConfig({ config: file }, env({ ZANO_RELAY_WEBHOOK_URL: "https://x.example/y", ZANO_RELAY_NOTIFY_WEBHOOK_URL: "https://x.example/y" })).notify.webhookUrl, null);
});

test("a refused webhook_url reads correctly after redaction: path — message, the URL never (QA N2)", () => {
  const file = path.join(home, "n2", "config.yaml");
  const cases: Array<[string, RegExp]> = [
    ['"http://hooks.example.com/S3CRETm"', /^ {2}- notify\.webhook_url — chỉ nhận https:\/\/, hoặc http:\/\/ tới 127\.0\.0\.1/m],
    ['"S3CRETn no url"', /^ {2}- notify\.webhook_url — không phải URL hợp lệ \(giá trị không in ra vì là bí mật\)$/m],
    ["12345", /^ {2}- notify\.webhook_url — \S+/m],
  ];
  for (const [value, expected] of cases) {
    writeConfig(file, `notify:\n  webhook_url: ${value}\n`);
    assert.throws(() => loadAppConfig({ config: file }, env()), (err: unknown) => {
      assert.ok(err instanceof ConfigError, value);
      const shown = SecretRedactionService.redactText(err.message);
      assert.match(shown, expected, value);
      assert.doesNotMatch(shown, /\[REDACTED\]/, "nothing of the message is masked");
      assert.doesNotMatch(shown, /S3CRET|12345/, "the value is never echoed");
      return true;
    });
  }
});

test("a YAML error on the webhook_url line does not leak the URL", () => {
  const file = writeConfig(path.join(home, "y", "config.yaml"), 'notify:\n  webhook_url: "https://hooks.example.com/S3CRETk\n  include_self: [\n');
  assert.throws(() => loadAppConfig({ config: file }, env()), (err: unknown) => {
    assert.ok(err instanceof ConfigError);
    assert.doesNotMatch(SecretRedactionService.redactText(err.message), /S3CRET/);
    return true;
  });
});

test("instances (ADR-0005, ADR-0006): no name = the default instance with its zano-relay config file, data dir, port and label", () => {
  for (const c of [loadAppConfig({}, env()), loadAppConfig({ instance: "default" }, env()), loadAppConfig({}, env({ ZANO_RELAY_INSTANCE: "default" }))]) {
    assert.equal(c.instance.name, "default");
    assert.equal(c.instance.isDefault, true);
    assert.equal(c.instance.launchdLabel, "local.zano-relay.daemon");
    assert.equal(c.source.path, path.join(home, ".config", "zano-relay", "config.yaml"));
    assert.equal(c.paths.dataDir, path.join(home, ".local", "share", "zano-relay"));
    assert.equal(c.paths.dbFile, path.join(home, ".local", "share", "zano-relay", "zano-relay.db"));
    assert.equal(c.paths.sessionFile, path.join(home, ".local", "share", "zano-relay", "session.json"));
    assert.equal(c.http.port, 8765);
  }
});

test("a named instance reads its own config and data dir; the usual precedence still applies on top", () => {
  const c = loadAppConfig({ instance: "work" }, env());
  assert.equal(c.instance.name, "work");
  assert.equal(c.instance.source, "flag");
  assert.equal(c.source.path, path.join(home, ".config", "zano-relay", "instances", "work", "config.yaml"));
  assert.equal(c.paths.dataDir, path.join(home, ".local", "share", "zano-relay", "instances", "work"));
  assert.equal(c.paths.mediaDir, path.join(home, ".local", "share", "zano-relay", "instances", "work", "media"));
  assert.equal(c.instance.launchdLabel, "local.zano-relay.work");
  assert.equal(loadAppConfig({}, env({ ZANO_RELAY_INSTANCE: "work" })).instance.source, "env");
  assert.equal(loadAppConfig({ instance: "home" }, env({ ZANO_RELAY_INSTANCE: "work" })).instance.name, "home", "--instance beats the env");

  const file = writeConfig(path.join(home, ".config", "zano-relay", "instances", "work", "config.yaml"), "http:\n  port: 8766\n");
  const fromFile = loadAppConfig({ instance: "work" }, env());
  assert.equal(fromFile.source.loaded, true);
  assert.equal(fromFile.source.path, file);
  assert.equal(fromFile.http.port, 8766);
  assert.equal(loadAppConfig({ instance: "work", port: 9100, dataDir: "/tmp/x" }, env()).http.port, 9100);
  assert.equal(loadAppConfig({ instance: "work", dataDir: "/tmp/x" }, env()).paths.dataDir, "/tmp/x");
  fs.rmSync(path.join(home, ".config", "zano-relay", "instances"), { recursive: true, force: true });
});

test("an invalid or reserved instance name is a config error (exit 78), from the flag or the env", () => {
  for (const bad of ["Work", "../x", "daemon", "a_b"]) {
    assert.throws(() => loadAppConfig({ instance: bad }, env()), ConfigError, bad);
  }
  assert.throws(() => loadAppConfig({}, env({ ZANO_RELAY_INSTANCE: "Nope" })), (e: unknown) => e instanceof ConfigError && /^\$ZANO_RELAY_INSTANCE: /.test(e.message));
});

test("the example config: unchanged for the default instance; a named one names itself, its label and its own port", () => {
  const tok = "x".repeat(43);
  const def = exampleConfigYaml("/abs/data", tok);
  assert.equal(exampleConfigYaml("/abs/data", tok, { name: "default", isDefault: true, launchdLabel: "local.zano-relay.daemon", dataDir: "/d", port: 8765 }), def);
  assert.match(def, /^ {2}port: 8765$/m);
  assert.match(def, /kickstart -k gui\/\$\(id -u\)\/local\.zano-relay\.daemon\)/);
  assert.doesNotMatch(def, /Instance "/);

  const named = exampleConfigYaml("/abs/work", tok, { name: "work", isDefault: false, launchdLabel: "local.zano-relay.work", dataDir: "/abs/work", port: 8766 });
  assert.match(named, /^# Zano-relay, instance "work"/);
  // the header names the commands an npx user has (instance create writes it), never a make target
  assert.match(named, /^# Lệnh cho instance này: thêm --instance work \(hoặc ZANO_RELAY_INSTANCE=work\)\.$/m);
  assert.doesNotMatch(named, /\bmake\b/);
  assert.match(named, /kickstart -k gui\/\$\(id -u\)\/local\.zano-relay\.work\)/);
  const parsed = YAML.parse(named) as { data_dir: string; http: { port: number; enabled: boolean }; send: { enabled: boolean }; notify: { webhook_url: string } };
  assert.equal(parsed.data_dir, "/abs/work");
  assert.equal(parsed.http.port, 8766);
  assert.equal(parsed.http.enabled, false);
  assert.equal(parsed.send.enabled, false);
  assert.equal(parsed.notify.webhook_url, "");
});

test("listener.stable_seconds: read as ms, 5..3600 (listener kicked)", () => {
  const ok = writeConfig(path.join(home, "stable", "config.yaml"), "listener:\n  stable_seconds: 90\n");
  assert.equal(loadAppConfig({ config: ok }, env()).listener.stableMs, 90_000);
  for (const bad of ["4", "3601", "1.5"]) {
    const f = writeConfig(path.join(home, "stable", `bad-${bad}.yaml`), `listener:\n  stable_seconds: ${bad}\n`);
    assert.throws(() => loadAppConfig({ config: f }, env()), ConfigError, bad);
  }
});

test("setConfigValue (ADR-0010): edits one key in place, keeps comments and the other keys, writes 0600 through a symlink, never rewrites a broken file", () => {
  const dir = fs.mkdtempSync(path.join(home, "set-"));
  const file = writeConfig(path.join(dir, "config.yaml"), "# đầu file\nhttp:\n  token: \"" + "t".repeat(40) + "\" # bí mật\nsend:\n  # công tắc\n  enabled: false\n");
  assert.equal(AppConfig.setConfigValue(file, ["send", "enabled"], true), true);
  assert.equal(fs.readFileSync(file, "utf8"), "# đầu file\nhttp:\n  token: \"" + "t".repeat(40) + "\" # bí mật\nsend:\n  # công tắc\n  enabled: true\n");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(AppConfig.readConfigFileNow(file).send.enabled, true);
  assert.equal(AppConfig.setConfigValue(file, ["send", "enabled"], true), false, "same value: untouched");

  // no send section at all
  const none = writeConfig(path.join(dir, "none.yaml"), "pacing:\n  min_delay_ms: 2000\n");
  AppConfig.setConfigValue(none, ["send", "enabled"], true);
  assert.deepEqual([AppConfig.readConfigFileNow(none).send.enabled, AppConfig.readConfigFileNow(none).pacing.min_delay_ms], [true, 2000]);

  // a missing file is created 0600 with only that key (and a header); reading a missing file gives the defaults
  const missing = path.join(dir, "new", "config.yaml");
  assert.equal(AppConfig.readConfigFileNow(missing).send.enabled, false);
  AppConfig.setConfigValue(missing, ["send", "enabled"], true);
  assert.equal(fs.statSync(missing).mode & 0o777, 0o600);
  assert.match(fs.readFileSync(missing, "utf8"), /^# Zano-relay[\s\S]*send:\n {2}enabled: true\n$/);

  // a symlinked config.yaml stays a symlink; its target is edited
  const real = writeConfig(path.join(dir, "real.yaml"), "send:\n  enabled: false\n");
  const link = path.join(dir, "link.yaml");
  fs.symlinkSync(real, link);
  AppConfig.setConfigValue(link, ["send", "enabled"], true);
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.match(fs.readFileSync(real, "utf8"), /enabled: true/);

  // broken YAML, a world-readable file or a result the schema refuses: nothing is written
  const broken = writeConfig(path.join(dir, "broken.yaml"), "send: [\n");
  assert.throws(() => AppConfig.setConfigValue(broken, ["send", "enabled"], true), ConfigError);
  assert.equal(fs.readFileSync(broken, "utf8"), "send: [\n");
  const loose = writeConfig(path.join(dir, "loose.yaml"), "send:\n  enabled: false\n");
  fs.chmodSync(loose, 0o644);
  assert.throws(() => AppConfig.setConfigValue(loose, ["send", "enabled"], true), /chmod 600/);
  assert.match(fs.readFileSync(loose, "utf8"), /enabled: false/);
  const typed = writeConfig(path.join(dir, "typed.yaml"), "send:\n  enabled: false\n");
  assert.throws(() => AppConfig.setConfigValue(typed, ["send", "per_minute"], 999), /không hợp lệ/);
  assert.equal(fs.readFileSync(typed, "utf8"), "send:\n  enabled: false\n");
});

test("setConfigValue (ADR-0010): the init-config file changes on exactly one line; long values, CRLF and a dangling symlink are kept", () => {
  const dir = fs.mkdtempSync(path.join(home, "set-lines-"));
  const example = AppConfig.exampleConfigYaml(path.join(dir, "data"), "t".repeat(43));
  const file = writeConfig(path.join(dir, "example.yaml"), example);
  AppConfig.setConfigValue(file, ["send", "enabled"], true);
  const before = example.split("\n");
  const after = fs.readFileSync(file, "utf8").split("\n");
  assert.equal(after.length, before.length);
  const changed = before.flatMap((line, i) => (line === after[i] ? [] : [[line.trim(), after[i]?.trim()]]));
  assert.deepEqual(changed, [["enabled: false", "enabled: true"]], "only the switch line, flow lists such as [zdn.vn, …] untouched");

  // a long quoted value is not folded, and CRLF line endings stay CRLF
  const url = `"https://example.com/hook/${"x".repeat(120)}"`;
  const crlf = writeConfig(path.join(dir, "crlf.yaml"), `notify:\r\n  webhook_url: ${url}\r\nsend:\r\n  enabled: false\r\n`);
  AppConfig.setConfigValue(crlf, ["send", "enabled"], true);
  assert.equal(fs.readFileSync(crlf, "utf8"), `notify:\r\n  webhook_url: ${url}\r\nsend:\r\n  enabled: true\r\n`);

  // a symlink whose target is gone stays a symlink: refused, nothing written
  const dangling = path.join(dir, "dangling.yaml");
  fs.symlinkSync(path.join(dir, "gone.yaml"), dangling);
  assert.throws(() => AppConfig.setConfigValue(dangling, ["send", "enabled"], true), /symlink trỏ tới file không tồn tại/);
  assert.ok(fs.lstatSync(dangling).isSymbolicLink());
  assert.equal(fs.existsSync(path.join(dir, "gone.yaml")), false);
});

test("setConfigValue (ADR-0010): another writer's change between read and write is kept (the edit is redone); one that never stops is refused", (t) => {
  const dir = fs.mkdtempSync(path.join(home, "set-race-"));
  const file = writeConfig(path.join(dir, "config.yaml"), "send:\n  enabled: false\n  per_minute: 5\n");
  const realRead = fs.readFileSync;
  const real = fs.realpathSync(file); // the edit works on the resolved path (the temp HOME may sit under a symlink)
  let reads = 0;
  // readConfigFile, then the text the edit starts from, then the check just before writing: the other writer saves in between
  const once = t.mock.method(fs, "readFileSync", ((p: fs.PathOrFileDescriptor, o?: unknown) => {
    if (p === real && ++reads === 3) fs.writeFileSync(file, "send:\n  enabled: false\n  per_minute: 7\n");
    return realRead(p, o as BufferEncoding);
  }) as typeof fs.readFileSync);
  assert.equal(AppConfig.setConfigValue(file, ["send", "enabled"], true), true);
  once.mock.restore();
  assert.equal(realRead(file, "utf8"), "send:\n  enabled: false\n  per_minute: 7\n".replace("enabled: false", "enabled: true"));

  let n = 0;
  t.mock.method(fs, "readFileSync", ((p: fs.PathOrFileDescriptor, o?: unknown) => {
    if (p === real) fs.writeFileSync(file, `send:\n  enabled: false\n  per_minute: ${10 + (n++ % 20)}\n`);
    return realRead(p, o as BufferEncoding);
  }) as typeof fs.readFileSync);
  assert.throws(() => AppConfig.setConfigValue(file, ["send", "enabled"], true), /đang bị chương trình khác sửa liên tục/);
});
