import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import type { ExecuteOutboundActionUseCase } from "../../outbound/index.ts";

/** What the Cloud review (ADR-0007 §7.2 to §7.4) needs from the daemon that runs it. */
export interface CloudReviewDeps {
  db: Db;
  /** the account the daemon listens for, and its Zalo uid ("Cloud của tôi" is another thread, linked by the owner) */
  accountId: number;
  ownUid: string;
  /** the write pipeline; notices and answers go out as origin `system`, approved drafts as `owner_zalo` */
  outbound: ExecuteOutboundActionUseCase;
  /**
   * How long the listener's current connection has been ready (its catch-up of what it missed is asked then), or null
   * while it is down: replies are read, and notices written, only once that catch-up had time to land
   */
  listenerReadyForMs: () => number | null;
  log: Logger;
  now: () => number;
  /** time zone of the times in notices (default: this machine's) */
  timeZone?: string;
}
