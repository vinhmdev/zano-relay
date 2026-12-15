import type { PhoneSyncProgress } from "../../account_sync/index.ts";

/** Where a phone sync request stands (`phone_sync_requests.status`). */
export type PhoneSyncRequestStatus = "queued" | "running" | "done" | "error" | "cancelled";

/** Who runs it: the daemon over its own listener, or the config UI after taking the free lease. */
export type PhoneSyncRunner = "daemon" | "ui";

/** One request to pull history from the owner's phone (ADR-0007 §5). Stored in `phone_sync_requests`. */
export interface PhoneSyncRequest {
  id: number;
  accountId: number;
  sinceMs: number;
  status: PhoneSyncRequestStatus;
  runBy: PhoneSyncRunner;
  requestedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  pid: number | null;
  result: Record<string, unknown> | null;
  reason: string | null;
  /** where the run stands (ADR-0009); null until the runner reports */
  progress: PhoneSyncProgress | null;
  /** the `sync_runs` row it started; null while queued, or when it ended before a run started */
  runId: number | null;
}

/**
 * How a phone pull ended: its counts, and why it stopped before storing everything the phone sent (null = it went
 * through to the end; a pull that skipped some messages is still whole, and says how many in `result`).
 */
export interface PhoneSyncEnd {
  result: Record<string, unknown>;
  stoppedBecause: string | null;
}

/** What running one request produced: how it ended, or "another sync runs now, try again shortly". */
export type PhoneSyncOutcome = ({ status: "done" | "error" } & PhoneSyncEnd) | { status: "busy" };

/** A phone sync cannot start now (another request is open, or another process holds the listener). */
export class PhoneSyncRequestBusyError extends Error {
  override name = "PhoneSyncRequestBusyError";
}

/** The instance has no account yet (never logged in): there is no phone to ask. */
export class PhoneSyncNoAccountError extends Error {
  override name = "PhoneSyncNoAccountError";
}
