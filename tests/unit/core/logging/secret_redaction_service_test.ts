import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { LoggerAdapter } from "../../../../src/core/logging/logger_adapter.ts";
import { SecretRedactionService } from "../../../../src/core/logging/secret_redaction_service.ts";

const { createLogger } = LoggerAdapter;
const { redact, redactText, maskUrl, registerSecretUrl } = SecretRedactionService;

describe("redaction", () => {
  test("secret keys in objects are masked at any depth", () => {
    const out = redact({ imei: "abc", nested: { cookie: [{ key: "zpw_sek", value: "S3CR3T" }] }, userAgent: "UA", list: [{ secretKey: "k" }] });
    const s = JSON.stringify(out);
    assert.ok(!s.includes("S3CR3T") && !s.includes('"abc"') && !s.includes('"k"'), s);
    assert.match(s, /"userAgent":"UA"/);
  });

  test("cookie strings and key=value secrets in free text are masked", () => {
    const s = redactText('Cookie: zpw_sek=AbC123; zpsid=XyZ; other=ok imei: 3f2a-11 "secretKey":"zz"');
    assert.ok(!/AbC123|XyZ|3f2a-11|"zz"/.test(s), s);
    assert.match(s, /other=ok/);
  });

  test("bearer tokens and authorization headers are masked, in text and as keys (review nit)", () => {
    const s = redactText('curl -H "Authorization: Bearer tok_ABC.def-123" ; authorization=Basic Zm9vOmJhcg== ; http_token: "T0KEN" ; bearer   lower_SECRET'); // gitleaks:allow (synthetic values for the redaction test)
    assert.ok(!/tok_ABC|Zm9vOmJhcg|T0KEN|lower_SECRET/.test(s), s);
    const o = JSON.stringify(redact({ headers: { Authorization: "Bearer XYZ" }, http_token: "ABC" }));
    assert.ok(!/XYZ|ABC/.test(o), o);
  });

  test("logger never prints secrets", () => {
    const lines: string[] = [];
    const log = createLogger("debug", (l) => lines.push(l));
    log.info("login with zpw_sek=TOPSECRET", { cookie: "TOPSECRET2", imei: "IMEI" });
    log.error("failed", new Error("bad token=TOPSECRET3"));
    const all = lines.join("\n");
    assert.ok(!/TOPSECRET|IMEI/.test(all), all);
    assert.equal(lines.length, 2);
  });

  test("the webhook URL is masked: as a key, after a webhook_url label, and once registered wherever its text appears", () => {
    const url = "https://orca.example.com/hooks/automation/whk_S3CRET0123456789?sig=ALSO";
    assert.equal(maskUrl(url), "https://orca.example.com/[REDACTED]");
    assert.equal(maskUrl("not a url"), "[REDACTED]");
    // a config line inside a YAML parse error, quoted or not
    assert.doesNotMatch(redactText(`  webhook_url: "${url}"\n  webhook_url: ${url}`), /S3CRET|ALSO/);
    assert.doesNotMatch(JSON.stringify(redact({ notify: { webhook_url: url, webhookUrl: url } })), /S3CRET|ALSO/);
    // anywhere else only once registered (config load does this)
    registerSecretUrl(url);
    const s = redactText(`POST ${url} failed; path /hooks/automation/whk_S3CRET0123456789?sig=ALSO refused; other https://zdn.vn/a.jpg kept`);
    assert.doesNotMatch(s, /S3CRET|ALSO/, s);
    assert.match(s, /https:\/\/orca\.example\.com\/\[REDACTED\]/);
    assert.match(s, /https:\/\/zdn\.vn\/a\.jpg/);
    // a short path is not registered on its own (it would mask unrelated text)
    registerSecretUrl("https://h.example/x");
    assert.equal(redactText("/x is fine"), "/x is fine");
  });
});

test("maskUrlWithTail keeps scheme, host and the last four characters only", () => {
  assert.equal(SecretRedactionService.maskUrlWithTail("https://hooks.example.com/automation/abc/secret-token-9f2c"), "https://hooks.example.com/…9f2c");
  assert.equal(SecretRedactionService.maskUrlWithTail("http://127.0.0.1:9999/x"), "http://127.0.0.1:9999/…");
  assert.equal(SecretRedactionService.maskUrlWithTail("not a url"), "[REDACTED]");
});
