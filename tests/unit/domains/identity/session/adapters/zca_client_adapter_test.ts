import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import net from "node:net";
import type { API } from "zca-js";
// the real zca-js Listener (not exported by the package entry): these tests reproduce the library's
// own socket behaviour, so a fake would prove nothing (see the depcruise rule zca-js-only-in-client-adapter)
import { Listener } from "../../../../../../node_modules/zca-js/dist/apis/listen.js";
import { LoggerAdapter } from "../../../../../../src/core/logging/logger_adapter.ts";
import { TemporaryListenerAdapter } from "../../../../../../src/domains/identity/session/adapters/temporary_listener_adapter.ts";
import { ZcaClientAdapter } from "../../../../../../src/domains/identity/session/adapters/zca_client_adapter.ts";
import type { ZaloListener } from "../../../../../../src/shared/zalo/zalo_client_model.ts";

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A TCP server on 127.0.0.1 that accepts connections and never answers the WebSocket upgrade. */
async function silentServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((s) => {
    sockets.add(s);
    s.on("error", () => {});
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `ws://127.0.0.1:${port}/`,
    close: () => new Promise<void>((r) => {
      for (const s of sockets) s.destroy();
      server.close(() => r());
    }),
  };
}

/** The smallest context zca-js's Listener constructor reads; no cookie or URL ever reaches Zalo. */
function realListener(url: string): Listener {
  const ctx = {
    cookie: { getCookieStringSync: () => "" },
    userAgent: "zano-relay-test",
    API_VERSION: 0,
    API_TYPE: 0,
    settings: { features: { socket: { retries: {}, close_and_retry_codes: [], rotate_error_codes: [] } } },
    options: { selfListen: false },
  };
  return new Listener(ctx as unknown as ConstructorParameters<typeof Listener>[0], [url]);
}

/** Collects uncaught exceptions while `fn` runs (an unhandled EventEmitter "error" lands here). */
async function catchUncaught(fn: () => Promise<void>): Promise<Error[]> {
  const seen: Error[] = [];
  const onUncaught = (err: Error) => { seen.push(err); };
  process.on("uncaughtException", onUncaught);
  try {
    await fn();
  } finally {
    process.off("uncaughtException", onUncaught);
  }
  return seen;
}

test("phone sync: a handshake that never completes times out without crashing the process (review round 2, important 1)", async () => {
  const server = await silentServer();
  try {
    const listener = realListener(server.url);
    const uncaught = await catchUncaught(async () => {
      await assert.rejects(
        TemporaryListenerAdapter.run(listener as unknown as ZaloListener, () => Promise.resolve("never"), { readyTimeoutMs: 300 }),
        /cipher_key/,
      );
      // ws aborts the handshake and emits "error" on a later tick, after the run's own handlers are gone
      await wait(200);
    });
    assert.deepEqual(uncaught.map((e) => e.message), []);
    assert.equal(listener.listenerCount("error"), 0, "the close guard is removed once the socket reports 'closed'");
  } finally {
    await server.close();
  }
});

test("the client adapter keeps one 'error' handler on the listener for good, so a stop() while connecting cannot crash (daemon path)", async () => {
  const server = await silentServer();
  try {
    const listener = realListener(server.url);
    const logged: string[] = [];
    const log = { ...LoggerAdapter.silentLogger, debug: (m: string) => { logged.push(m); } };
    const api = { getOwnId: () => "7001000000000000001", listener } as unknown as API;
    new ZcaClientAdapter(api, { imei: "i", userAgent: "ua", cookie: [] }, log);
    assert.equal(listener.listenerCount("error"), 1);
    const uncaught = await catchUncaught(async () => {
      listener.start();
      await wait(50);
      listener.stop();
      await wait(200);
    });
    assert.deepEqual(uncaught.map((e) => e.message), []);
    assert.equal(logged.length, 1);
    assert.match(logged[0] ?? "", /Listener Zalo báo lỗi: WebSocket was closed before the connection was established/);
  } finally {
    await server.close();
  }
});

/**
 * A stand-in API whose syncMessages looks up ids the way zca-js 2.4.0 does (dist/apis/syncMessages.js resolveIds):
 * `api.decryptGlobalID` read off the API object at call time, one call per chunk of 50, back to back.
 */
function idLookupApi(chunks: number, fail = false) {
  const log: string[] = [];
  const api = {
    getOwnId: () => "7001000000000000001",
    listener: new EventEmitter(),
    decryptGlobalID: async (ids: string[]) => { log.push(`lookup:${ids.length}`); return { data: {} }; },
    syncMessages: async (opts: { from: number }) => {
      log.push(`sync:${opts.from}`);
      for (let i = 0; i < chunks; i++) await api.decryptGlobalID(Array.from({ length: 50 }, (_, j) => `n${i}-${j}`));
      if (fail) throw new Error("The phone stopped sending sync data");
      return { conversations: [], errors: [] };
    },
  };
  return { api, log };
}

test("phone sync: every id lookup zca-js makes waits for the pacer first, and the original lookup is put back after (ADR-0009)", async () => {
  const { api, log } = idLookupApi(3);
  const original = api.decryptGlobalID;
  const client = new ZcaClientAdapter(api as unknown as API, { imei: "i", userAgent: "ua", cookie: [] }, LoggerAdapter.silentLogger);
  await client.syncFromPhone({ from: 0, listenerRunning: true, beforeIdLookup: async () => { log.push("pace"); } });
  assert.deepEqual(log, ["sync:0", "pace", "lookup:50", "pace", "lookup:50", "pace", "lookup:50"]);
  assert.equal(api.decryptGlobalID, original);

  // a sync that fails still puts the original back; without a pacer nothing is wrapped
  const failing = idLookupApi(1, true);
  const failingOriginal = failing.api.decryptGlobalID;
  const c2 = new ZcaClientAdapter(failing.api as unknown as API, { imei: "i", userAgent: "ua", cookie: [] }, LoggerAdapter.silentLogger);
  await assert.rejects(c2.syncFromPhone({ from: 5, listenerRunning: true, beforeIdLookup: async () => { failing.log.push("pace"); } }), /stopped sending/);
  assert.equal(failing.api.decryptGlobalID, failingOriginal);
  await assert.rejects(c2.syncFromPhone({ from: 5, listenerRunning: true }), /stopped sending/);
  assert.deepEqual(failing.log, ["sync:5", "pace", "lookup:50", "sync:5", "lookup:50"]);
});
