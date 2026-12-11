import type { SessionLostReason } from "../../../identity/session/index.ts";

/** One loss of the Zalo session, open until the listener connects again (`session_incidents`). */
export interface SessionIncident {
  id: number;
  reason: SessionLostReason;
  openedAt: number;
  resolvedAt: number | null;
}
