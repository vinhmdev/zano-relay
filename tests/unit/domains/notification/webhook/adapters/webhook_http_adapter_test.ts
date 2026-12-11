import { test } from "node:test";
import assert from "node:assert/strict";
import { WebhookHttpAdapter } from "../../../../../../src/domains/notification/webhook/adapters/webhook_http_adapter.ts";
import { closedPort, startWebhookServer, WEBHOOK_SECRET_PATH } from "../../../../../support/webhook_server_fixture.ts";

const opts = { timeoutMs: 1000, event: "zalo.messages", deliveryId: "zalo.messages:1:1-1", instance: "work", accountZaloUid: "4001000000000000001" };

test("POSTs the body as JSON and reports the status and Retry-After", async () => {
  const srv = await startWebhookServer();
  try {
    srv.replies.push({ status: 429, headers: { "retry-after": "7" } });
    const res = await WebhookHttpAdapter.post(srv.url, JSON.stringify({ a: 1 }), opts);
    assert.deepEqual(res, { kind: "response", httpStatus: 429, retryAfter: "7" });
    assert.deepEqual(srv.received[0]?.body, { a: 1 });
    const h = srv.received[0]?.headers ?? {};
    assert.equal(h["x-zano-relay-event"], "zalo.messages");
    assert.equal(h["x-zano-relay-delivery"], opts.deliveryId);
    assert.deepEqual(Object.keys(h).filter((k) => k.startsWith("x-")).sort(),
      ["x-zano-relay-account", "x-zano-relay-delivery", "x-zano-relay-event", "x-zano-relay-instance"], "only the zano-relay headers");
    assert.match(String(h["user-agent"]), /^zano-relay-webhook\//);
    // ADR-0005: the source instance and account ride in headers too
    assert.equal(srv.received[0]?.headers["x-zano-relay-instance"], "work");
    assert.equal(srv.received[0]?.headers["x-zano-relay-account"], "4001000000000000001");
  } finally {
    await srv.close();
  }
});

test("the account header is left out when the account is unknown; the instance header never is", async () => {
  const srv = await startWebhookServer();
  try {
    await WebhookHttpAdapter.post(srv.url, "{}", { ...opts, instance: "default", accountZaloUid: null });
    assert.equal(srv.received[0]?.headers["x-zano-relay-instance"], "default");
    assert.equal("x-zano-relay-account" in (srv.received[0]?.headers ?? {}), false);
  } finally {
    await srv.close();
  }
});

test("a redirect is reported, never followed", async () => {
  const srv = await startWebhookServer();
  try {
    srv.replies.push({ status: 302, headers: { location: "http://127.0.0.1:9/elsewhere" } });
    const res = await WebhookHttpAdapter.post(srv.url, "{}", opts);
    assert.equal(res.kind === "response" ? res.httpStatus : null, 302);
    assert.equal(srv.received.length, 1);
  } finally {
    await srv.close();
  }
});

test("network errors and timeouts never contain the URL", async () => {
  const port = await closedPort();
  const url = `http://127.0.0.1:${port}${WEBHOOK_SECRET_PATH}?k=S3CRET`;
  const refused = await WebhookHttpAdapter.post(url, "{}", opts);
  assert.equal(refused.kind, "no_response");
  if (refused.kind === "no_response") {
    assert.equal(refused.timedOut, false);
    assert.match(refused.error, /ECONNREFUSED|fetch failed/);
    assert.doesNotMatch(refused.error, /S3CRET|hooks\/automation/);
  }
  // a fetch whose error repeats the URL (as some do) is masked too
  const leaky = await WebhookHttpAdapter.post(url, "{}", { ...opts, fetch: () => Promise.reject(new Error(`cannot reach ${url}`)) });
  assert.equal(leaky.kind === "no_response" ? leaky.error : "", `cannot reach http://127.0.0.1:${port}/[REDACTED]`);

  const srv = await startWebhookServer();
  try {
    srv.replies.push({ delayMs: 500 });
    const slow = await WebhookHttpAdapter.post(srv.url, "{}", { ...opts, timeoutMs: 50 });
    assert.deepEqual(slow, { kind: "no_response", timedOut: true, aborted: false, error: "hết thời gian chờ 50 ms" });
  } finally {
    await srv.close();
  }
});

test("the caller's stop signal ends a POST at once, even when fetch ignores it, and says aborted (review 1)", async () => {
  const stop = new AbortController();
  const blackhole = () => new Promise<Response>(() => {});
  setTimeout(() => stop.abort(), 50);
  const t0 = performance.now();
  const res = await WebhookHttpAdapter.post("https://hooks.example.com/x", "{}", { ...opts, timeoutMs: 10_000, fetch: blackhole, signal: stop.signal });
  assert.ok(performance.now() - t0 < 1000);
  assert.deepEqual(res, { kind: "no_response", timedOut: false, aborted: true, error: "dừng giữa chừng (tiến trình đang dừng)" });

  // the timeout still applies to such a fetch
  const late = await WebhookHttpAdapter.post("https://hooks.example.com/x", "{}", { ...opts, timeoutMs: 50, fetch: blackhole, signal: new AbortController().signal });
  assert.deepEqual(late, { kind: "no_response", timedOut: true, aborted: false, error: "hết thời gian chờ 50 ms" });
});
