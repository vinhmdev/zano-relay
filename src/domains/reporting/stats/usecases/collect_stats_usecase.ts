import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { MigrationAdapter } from "../../../../core/database/migration_adapter.ts";
import { CONTACTS_OWNED_TABLES } from "../../../directory/contacts/index.ts";
import { GROUPS_OWNED_TABLES } from "../../../directory/groups/index.ts";
import { ZALO_EVENTS_OWNED_TABLES } from "../../../directory/zalo_events/index.ts";
import { ACCOUNT_OWNED_TABLES } from "../../../identity/account/index.ts";
import { SESSION_OWNED_TABLES } from "../../../identity/session/index.ts";
import { ATTACHMENTS_OWNED_TABLES } from "../../../media/attachments/index.ts";
import { MEDIA_FILES_OWNED_TABLES } from "../../../media/media_files/index.ts";
import { OUTBOUND_OWNED_TABLES } from "../../../messaging/outbound/index.ts";
import { DRAFTS_OWNED_TABLES } from "../../../messaging/drafts/index.ts";
import { SEND_POLICIES_OWNED_TABLES } from "../../../messaging/send_policies/index.ts";
import { WEBHOOK_OWNED_TABLES } from "../../../notification/webhook/index.ts";
import { ConversationRepository, CONVERSATIONS_OWNED_TABLES } from "../../../messaging/conversations/index.ts";
import { MESSAGES_OWNED_TABLES, MessageRepository } from "../../../messaging/messages/index.ts";
import { SYNC_RUNS_OWNED_TABLES, SyncRunRepository } from "../../../sync/sync_runs/index.ts";
import { SYNC_STATE_OWNED_TABLES } from "../../../sync/sync_state/index.ts";
import { LISTENER_LEASES_OWNED_TABLES } from "../../../sync/listener_leases/index.ts";
import { PHONE_SYNC_REQUESTS_OWNED_TABLES } from "../../../sync/phone_sync_requests/index.ts";
import type { Stats } from "../models/stats_model.ts";
import { StatsFormatService } from "../services/stats_format_service.ts";

/** Tables counted by `stats`, each taken from its owner's entrypoint (messages first, then its attachments). */
function countedTables(): string[] {
  const [messagesTable, ...messageChildren] = MESSAGES_OWNED_TABLES;
  return [
    ...ACCOUNT_OWNED_TABLES, ...CONTACTS_OWNED_TABLES, ...GROUPS_OWNED_TABLES, ...CONVERSATIONS_OWNED_TABLES,
    messagesTable, ...ATTACHMENTS_OWNED_TABLES, ...messageChildren,
    ...ZALO_EVENTS_OWNED_TABLES, ...SYNC_STATE_OWNED_TABLES, ...SYNC_RUNS_OWNED_TABLES,
    ...MEDIA_FILES_OWNED_TABLES, ...OUTBOUND_OWNED_TABLES, ...LISTENER_LEASES_OWNED_TABLES, ...WEBHOOK_OWNED_TABLES,
    ...SESSION_OWNED_TABLES, ...PHONE_SYNC_REQUESTS_OWNED_TABLES, ...DRAFTS_OWNED_TABLES, ...SEND_POLICIES_OWNED_TABLES,
  ];
}

function execute(db: Db, top = 10): Stats {
  const applied = MigrationAdapter.migrationStatus(db).filter((m) => m.applied);
  const counts: Record<string, number> = {};
  for (const t of countedTables()) counts[t] = DatabaseAdapter.countRows(db, t);
  return {
    schemaVersion: applied.length ? Math.max(...applied.map((m) => m.version)) : 0,
    counts,
    messagesBySource: new MessageRepository(db).countMessagesBySource(),
    topConversations: new ConversationRepository(db).listTopConversations(top),
    lastRuns: new SyncRunRepository(db).listRecentRuns(5),
  };
}

/** The same numbers as text for the terminal (`stats` without --json). */
function text(db: Db, top = 10): string {
  return StatsFormatService.formatStats(execute(db, top));
}

export const CollectStatsUseCase = { execute, text } as const;
