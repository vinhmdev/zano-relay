import type { WebhookEvent } from "./webhook_delivery_model.ts";

/** The id of the target made from `notify.webhook_url`, before and after its import (migration 0015 uses it too). */
export const CONFIG_TARGET_ID = "config";

/** Which help text and icon a target gets; all three are the ADR-0004 webhook. */
export type PingTargetKind = "orca" | "n8n" | "custom";

/** What the last "Gửi thử" to a target gave. `error` is redacted and never holds the URL. */
export interface PingTestResult {
  testedAt: number;
  isOk: boolean;
  httpStatus: number | null;
  durationMs: number | null;
  error: string | null;
}

/** One receiver of notifications, kept in `webhook_targets.json` (0600) and nowhere else (ADR-0007 §10). */
export interface PingTarget {
  targetId: string;
  /** grows with every change the owner makes; a test leaves it alone */
  version: number;
  kind: PingTargetKind;
  label: string;
  /** a capability secret: never in the database, a log line or an API answer */
  url: string;
  events: WebhookEvent[];
  isEnabled: boolean;
  lastTest: PingTestResult | null;
}

/** The targets in force. `isImportPending`: there is no file yet and the one target is `notify.webhook_url`. */
export interface PingTargetList {
  targets: PingTarget[];
  isImportPending: boolean;
}

/** A target as the page and the CLI show it: the URL masked, with its rows in the outbox. */
export interface PingTargetView extends Omit<PingTarget, "url"> {
  urlMasked: string;
  pendingDeliveryCount: number;
  failedDeliveryCount: number;
}

/** Why a change to the targets was refused; `unreadable`: webhook_targets.json is broken or readable by others. */
export type PingTargetProblem = "not_found" | "version_conflict" | "invalid" | "unreadable";

/** A refused change or an unreadable file, in Vietnamese for the owner; never contains a URL. */
export class PingTargetError extends Error {
  override name = "PingTargetError";
  readonly problem: PingTargetProblem;

  constructor(problem: PingTargetProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}
