/**
 * Moves Vitest's fake clock the way a browser would: in small steps, letting each step's responses, promises,
 * renders and effects (Preact runs effects after a frame or a 35 ms timer) settle before the next step.
 */
import { act } from "@testing-library/preact";
import { vi } from "vitest";

/** One real event-loop turn: fetch Response bodies are read outside the faked timers. */
const flushIo = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const STEP_MS = 50;
const SETTLE_ROUNDS = 4;

async function step(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let turn = 0; turn < 3; turn += 1) await flushIo();
  });
}

export async function advanceFakeClock(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= STEP_MS) await step(Math.min(STEP_MS, left));
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) await step(0);
}

export function useFakeClock(): void {
  vi.useFakeTimers({
    now: Date.UTC(2026, 11, 10, 3, 0),
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "requestAnimationFrame", "cancelAnimationFrame"],
  });
}
