/**
 * When the listener reconnects, when a connection counts as healthy again, and when the account's
 * single web listener looks taken by another client (ADR-0004 §7, "listener kicked"). Pure: no timers,
 * no I/O.
 *
 * Evidence (2026-12-10, daemon.log): after `3003 KICKOUT_BY_WORKER` every reconnect opened the socket and
 * Zalo closed it again with 1006 within 1–2 ms. The counter was reset on every `connected`, so the
 * listener retried every 5 s for hours, always "lần 1/20", and never told anyone.
 */

/** A connection that dropped sooner than this after `connected` never really worked (Zalo refused it). */
const IMMEDIATE_DROP_MS = 5_000;
/** The close code of those refusals in the 2026-12-10 log (abnormal closure, within 1–2 ms of opening). */
const CLOSE_ABNORMAL = 1006;
/** This many such drops inside KICKED_WINDOW_MS: another Zalo Web / client holds the account's web listener. */
const KICKED_AFTER_DROPS = 3;
const KICKED_WINDOW_MS = 120_000;

/**
 * Delay before reconnect attempt `failures` (1 = the first after a drop): exponential from `baseMs`,
 * doubling each time, capped at `maxMs`, with jitter (50–100 % of the step, like the webhook's retries)
 * so restarts and several instances do not reconnect in lockstep. `random` is in [0, 1).
 */
function delayMs(failures: number, o: { baseMs: number; maxMs: number }, random: number): number {
  const step = Math.min(o.maxMs, o.baseMs * 2 ** Math.max(0, Math.min(failures - 1, 30)));
  return Math.max(1, Math.round(step * (0.5 + 0.5 * random)));
}

/** The connection that just dropped stayed up at least `stableMs`: the failure count starts over. */
function wasStable(upMs: number | null, stableMs: number): boolean {
  return upMs !== null && upMs >= stableMs;
}

/**
 * The observed refusal: the socket opened (`connected`) and Zalo closed it with 1006 within 5 s. Other codes,
 * or a drop after a while, are ordinary network trouble (Wi-Fi handover, waking from sleep) and must not
 * raise a "close Zalo Web" alert.
 */
function isRefusedConnect(upMs: number | null, code: number): boolean {
  return upMs !== null && upMs < IMMEDIATE_DROP_MS && code === CLOSE_ABNORMAL;
}

/** Record a refused connect at `now`; returns the refusals still inside the window, oldest first. */
function recordRefusedConnect(refusedAt: readonly number[], now: number): number[] {
  return [...refusedAt.filter((t) => now - t < KICKED_WINDOW_MS), now];
}

/** Enough refused connects inside the window to say the listener is taken elsewhere. */
function looksKicked(refusedAt: readonly number[]): boolean {
  return refusedAt.length >= KICKED_AFTER_DROPS;
}

export const ReconnectPolicyService = { delayMs, wasStable, isRefusedConnect, recordRefusedConnect, looksKicked } as const;
