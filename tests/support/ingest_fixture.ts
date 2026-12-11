import { ContactMapper, ContactRepository } from "../../src/domains/directory/contacts/index.ts";
import { GroupRepository } from "../../src/domains/directory/groups/index.ts";
import { SaveAccountUseCase } from "../../src/domains/identity/account/index.ts";
import { ConversationRepository } from "../../src/domains/messaging/conversations/index.ts";
import { MessageRepository } from "../../src/domains/messaging/messages/index.ts";
import { IngestPayloadUseCase } from "../../src/domains/sync/ingest/index.ts";
import { SELF_PROFILE } from "../fixtures/zalo_payload_fixture.ts";
import { memoryDb, tickingClock } from "./database_fixture.ts";

/** In-memory db with the owner's account, every repository on one ticking clock, and an ingest use case. */
export function ingestSetup() {
  const db = memoryDb();
  const now = tickingClock();
  const accounts = new SaveAccountUseCase(db, now);
  const contacts = new ContactRepository(db, now);
  const groups = new GroupRepository(db, now);
  const conversations = new ConversationRepository(db, now);
  const messages = new MessageRepository(db, now);
  const accountId = accounts.upsertAccount(ContactMapper.fromUser(SELF_PROFILE, "self"), true);
  const ingestor = new IngestPayloadUseCase(db, accountId, now);
  return { db, accounts, contacts, groups, conversations, messages, accountId, ingestor };
}
