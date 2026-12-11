import type { ZaloListener } from "../../../../shared/zalo/zalo_client_model.ts";

/** How long to wait for the websocket's cipher key before giving up. */
const CIPHER_KEY_TIMEOUT_MS = 30_000;
/** How long a stopped listener may take to report 'closed' before its last "error" guard is dropped. */
const CLOSE_GUARD_MS = 10_000;

/**
 * Stop the listener with an "error" handler attached until it reports 'closed'. zca-js stop() calls
 * ws.close(); on a socket still CONNECTING, ws aborts the handshake and emits "error" on a later tick
 * (review round 2, important 1), after the run's own handlers are gone.
 */
function stopGuarded(listener: ZaloListener): void {
  const swallow = (): void => {};
  let guard: NodeJS.Timeout | null = null;
  const done = (): void => {
    if (guard) clearTimeout(guard);
    listener.off("error", swallow);
    listener.off("closed", done);
  };
  listener.on("error", swallow);
  listener.on("closed", done);
  guard = setTimeout(done, CLOSE_GUARD_MS);
  guard.unref();
  listener.stop();
}

/**
 * Run `request` on a listener started only for it (phone sync from the CLI): start, wait for the
 * cipher key, run, stop. zca-js emits "error" on a socket error, and an EventEmitter "error" without
 * a handler throws and crashes the process, so "error" and "closed" are handled for the whole run and
 * turn into a rejection. `signal` aborts the run (e.g. the listener lease was lost). Every exit path
 * clears the timer, removes the run's handlers and stops the listener, keeping an "error" guard
 * until the socket reports 'closed'.
 */
async function run<T>(listener: ZaloListener, request: () => Promise<T>, opts: { signal?: AbortSignal; readyTimeoutMs?: number } = {}): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  let onReady: () => void = () => {};
  let onError: (err: unknown) => void = () => {};
  let onClosed: (code: number, reason: string) => void = () => {};
  let onAbort: () => void = () => {};
  // rejects on the first socket error, close or abort, at any point of the run
  const failure = new Promise<never>((_, reject) => {
    onError = (err) => reject(new Error(`Listener lỗi: ${err instanceof Error ? err.message : String(err)}`));
    onClosed = (code, reason) => reject(new Error(`Listener bị đóng (code ${code}${reason ? `: ${reason}` : ""})`));
    onAbort = () => reject(opts.signal?.reason instanceof Error ? opts.signal.reason : new Error("Đã huỷ"));
  });
  const ready = new Promise<void>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Listener không nhận được cipher_key sau ${Math.round((opts.readyTimeoutMs ?? CIPHER_KEY_TIMEOUT_MS) / 1000)}s`)), opts.readyTimeoutMs ?? CIPHER_KEY_TIMEOUT_MS);
    onReady = () => resolve();
  });
  // a rejection nobody awaits yet (e.g. start() throws first) must not become an unhandled rejection
  failure.catch(() => {});
  ready.catch(() => {});
  listener.on("error", onError);
  listener.on("closed", onClosed);
  listener.on("cipher_key", onReady);
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  let started = false;
  try {
    opts.signal?.throwIfAborted();
    listener.start();
    started = true;
    await Promise.race([ready, failure]);
    return await Promise.race([request(), failure]);
  } finally {
    if (timer) clearTimeout(timer);
    listener.off("error", onError);
    listener.off("closed", onClosed);
    listener.off("cipher_key", onReady);
    opts.signal?.removeEventListener("abort", onAbort);
    // zca-js stop() is a no-op when the socket is already gone
    if (started) stopGuarded(listener);
  }
}

export const TemporaryListenerAdapter = { run } as const;
