import { LoggerAdapter } from "../../src/core/logging/logger_adapter.ts";
import type { Db } from "../../src/core/database/database_adapter.ts";
import { ConversationRepository, type Conversation } from "../../src/domains/messaging/conversations/index.ts";
import { ExecuteOutboundActionUseCase } from "../../src/domains/messaging/outbound/index.ts";
import type { OutboundDeps } from "../../src/domains/messaging/outbound/usecases/execute_outbound_action_usecase.ts";
import type { ResolvedConfig } from "../../src/shared/config/app_config.ts";
import { T0 } from "../fixtures/zalo_payload_fixture.ts";
import { FakeZaloClient } from "./zalo_client_fake.ts";

/** One hour after the seeded archive's last message: drafts made at this time have no newer messages yet. */
export const DRAFT_NOW = T0 + 3_600_000;

/** A movable clock for draft tests. */
export function draftClock(start = DRAFT_NOW): { now: () => number; advance: (ms: number) => void } {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

/** A conversation of the seeded archive by its Zalo thread id. */
export function conversationOf(db: Db, zaloThreadId: string): Conversation {
  const c = new ConversationRepository(db).conversationsByZaloThreadId(zaloThreadId)[0];
  if (!c) throw new Error(`no conversation ${zaloThreadId}`);
  return c;
}

/**
 * The send pipeline as the config page builds it, on a fake Zalo client. Defaults: sending OFF, empty allowlist (the
 * agents' gates closed), no dry run, 2 per minute and 5 per hour (the owner's live limits). `configFile` is where the send
 * switch is read; the default does not exist, so an agent's write is refused (fail closed). `isLinkedCloudThread` marks
 * the linked "Cloud của tôi" thread; left out, there is none. `pacerWait` runs while a write waits for its turn.
 */
export function outboundFor(
  db: Db, now: () => number, send: Partial<ResolvedConfig["send"]> = {}, configFile = "/nonexistent/zano-relay-draft-test/config.yaml",
  isLinkedCloudThread?: (c: Conversation) => boolean,
  saveAsDraft?: OutboundDeps["saveAsDraft"],
  pacerWait: () => Promise<void> = async () => {},
): { outbound: ExecuteOutboundActionUseCase; client: FakeZaloClient } {
  const client = new FakeZaloClient();
  const outbound = new ExecuteOutboundActionUseCase({
    db, send: { enabled: false, dryRun: false, allowlist: [], perMinute: 2, perHour: 5, uploadDirs: [], ...send }, maxFileBytes: 1_000_000,
    // a config file that does not exist: an agent's write would be refused (fail closed); the owner's never reads it
    configFile, turnOnHint: { page: "web", cli: "config send on" },
    log: LoggerAdapter.silentLogger, now, zalo: async () => client, pacer: () => ({ wait: pacerWait }),
    listenerReady: () => false,
    ...(isLinkedCloudThread ? { isLinkedCloudThread } : {}),
    ...(saveAsDraft ? { saveAsDraft, clientLabel: "test-agent" } : {}),
  });
  return { outbound, client };
}
