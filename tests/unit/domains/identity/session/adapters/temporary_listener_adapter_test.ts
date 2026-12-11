import { test } from "node:test";
import assert from "node:assert/strict";
import { TemporaryListenerAdapter } from "../../../../../../src/domains/identity/session/adapters/temporary_listener_adapter.ts";
import { FakeListener } from "../../../../../support/zalo_client_fake.ts";

const { run } = TemporaryListenerAdapter;
const tick = () => new Promise<void>((r) => setImmediate(r));
const handlers = (l: FakeListener) => ["error", "closed", "cipher_key"].map((e) => l.listenerCount(e));

test("runs the request after the cipher key, then stops the listener and removes its handlers", async () => {
  const l = new FakeListener();
  const p = run(l, () => Promise.resolve("ok"));
  assert.equal(await p, "ok");
  assert.equal(l.started, 1);
  assert.equal(l.stopped, 1);
  assert.deepEqual(handlers(l), [0, 0, 0]);
});

test("a socket 'error' rejects instead of crashing the process (review important 1)", async () => {
  const l = new FakeListener();
  const p = run(l, () => new Promise<string>(() => {}));
  await tick();
  // an EventEmitter 'error' with no handler would throw here
  l.emit("error", new Error("ECONNRESET"));
  await assert.rejects(p, /Listener lỗi: ECONNRESET/);
  assert.equal(l.stopped, 1);
  assert.deepEqual(handlers(l), [0, 0, 0]);
});

test("'closed' before or during the request rejects", async () => {
  const l = new FakeListener();
  l.sendCipherKey = false;
  const early = run(l, () => Promise.resolve("never"));
  await tick();
  l.fire("closed", 1006, "abnormal");
  await assert.rejects(early, /đóng \(code 1006: abnormal\)/);
  const l2 = new FakeListener();
  const during = run(l2, () => new Promise<string>(() => {}));
  await tick();
  l2.fire("closed", 3000, "");
  await assert.rejects(during, /code 3000/);
  assert.deepEqual(handlers(l2), [0, 0, 0]);
});

test("start() throwing synchronously leaves no timer and no unhandled rejection", async () => {
  const l = new FakeListener();
  l.start = () => { throw new Error("Already started"); };
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  try {
    await assert.rejects(run(l, () => Promise.resolve(1), { readyTimeoutMs: 20 }), /Already started/);
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(unhandled, []);
    assert.equal(l.stopped, 0, "never started, so not stopped");
    assert.deepEqual(handlers(l), [0, 0, 0]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("no cipher key in time → rejects and stops; abort → rejects and stops", async () => {
  const l = new FakeListener();
  l.sendCipherKey = false;
  await assert.rejects(run(l, () => Promise.resolve(1), { readyTimeoutMs: 10 }), /cipher_key/);
  assert.equal(l.stopped, 1);
  const l2 = new FakeListener();
  const ac = new AbortController();
  const p = run(l2, () => new Promise<number>(() => {}), { signal: ac.signal });
  await tick();
  ac.abort(new Error("lease lost"));
  await assert.rejects(p, /lease lost/);
  assert.equal(l2.stopped, 1);
});
