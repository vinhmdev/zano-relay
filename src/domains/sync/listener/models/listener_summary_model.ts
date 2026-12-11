import type { Db } from "../../../../core/database/database_adapter.ts";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import type { ResolvedConfig } from "../../../../shared/config/app_config.ts";
import type { SessionLostReason } from "../../../identity/session/index.ts";
import type { IngestCounters, IngestHooks } from "../../ingest/index.ts";

export interface ListenerOptions {
  /** On (re)connect, ask the server for messages newer than the newest stored one. */
  catchUp: boolean;
  /** Our own reconnect after zca-js gives up ('closed'): the first delay, doubled per failure (with jitter). */
  reconnectBaseMs: number;
  /** the longest delay between two reconnect attempts */
  reconnectMaxMs: number;
  /**
   * A connection must stay up this long before the failure count and the backoff start over (and a
   * `listener_kicked` incident ends). A connect that Zalo drops sooner is still a failure.
   */
  stableMs: number;
  /**
   * Give up after this many failures in a row (closes without a connection that stayed up `stableMs`).
   * Not while the listener is kicked (another client holds it): then it retries at `reconnectMaxMs` for as
   * long as it takes, since exiting would only make launchd log in again and be refused again.
   */
  maxReconnects: number;
  /** how often sync_runs.heartbeat_at is refreshed (see SyncRunRepository.activeListenRun) */
  heartbeatMs: number;
  /** how often the listener lease is refreshed (see ListenerLeaseRepository) */
  leaseHeartbeatMs: number;
  /** who is asking for the lease: the `listen` command or the `daemon` */
  holderKind: "listen" | "daemon";
}

/**
 * The listener was not started because another process owns the account's single web listener:
 * a live `sync --phone-sync`, `listen` or `daemon` (listener lease).
 */
export class ListenerBlockedError extends Error {
  override name = "ListenerBlockedError";
}

/**
 * Observers of the listener's lifecycle (the webhook's session_lost notification). Called synchronously
 * from listener events; a throwing observer is logged and counted as a handler error.
 */
export interface ListenerHooks {
  /**
   * The socket connected, which needs a valid session: any session incident is over, except
   * `listener_kicked` (Zalo may still drop the connection at once; see onListenerStable).
   */
  onConnected?: () => void;
  /** The connection stayed up `stableMs`: the listener is the account's again (a `listener_kicked` incident ends). */
  onListenerStable?: () => void;
  /**
   * Zalo Web opened elsewhere (3000; the listener then stops), or another client holds the listener
   * (`listener_kicked`: 3003 or repeated immediate drops; the listener keeps retrying slowly). Called once
   * per kicked spell, and again only after a stable connection ended it.
   */
  onSessionLost?: (reason: Extract<SessionLostReason, "duplicate_connection" | "listener_kicked">) => void;
}

/**
 * What runs beside the listener in the process that owns it, provided by bootstrap (the webhook,
 * ADR-0004), so this feature never imports the provider. `listen` calls it like the daemon does.
 */
export interface ListenerCompanion {
  readonly hooks: IngestHooks & ListenerHooks;
  /** The saved session was unusable at startup: report it (and with `hold`, stay until reported). */
  reportSessionLost(reason: Extract<SessionLostReason, "no_session" | "login_failed">, opts: { hold?: AbortSignal }): Promise<void>;
  /** This process owns the listener now. */
  start(): void;
  /** The listener stopped; with `hold` (it ended with 3000) stay until the loss is reported. */
  stop(opts: { hold?: AbortSignal }): Promise<void>;
}

/** Builds the companion for one run; null when it is turned off (e.g. no notify.webhook_url). */
export type ListenerCompanionFactory = (db: Db, config: ResolvedConfig, log: Logger) => ListenerCompanion | null;

/** `lease_lost`: another process took the lease over after ours went stale (e.g. the Mac slept). */
export type ListenerStopReason = "signal" | "duplicate_connection" | "gave_up" | "manual" | "lease_lost";

export interface ListenerSummary {
  accountId: number;
  stopReason: ListenerStopReason;
  connects: number;
  reconnects: number;
  handlerErrors: number;
  ingest: IngestCounters;
}
