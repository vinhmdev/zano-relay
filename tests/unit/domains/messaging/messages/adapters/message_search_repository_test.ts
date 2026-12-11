import { test } from "node:test";
import assert from "node:assert/strict";
import { ContactMapper } from "../../../../../../src/domains/directory/contacts/index.ts";
import { SaveAccountUseCase } from "../../../../../../src/domains/identity/account/index.ts";
import { MessageMapper } from "../../../../../../src/domains/messaging/messages/index.ts";
import { MessageSearchRepository } from "../../../../../../src/domains/messaging/messages/adapters/message_search_repository.ts";
import { SearchQueryService } from "../../../../../../src/domains/messaging/messages/services/search_query_service.ts";
import { IngestPayloadUseCase } from "../../../../../../src/domains/sync/ingest/index.ts";
import { FRIEND_A, MSG, OWN_ID, SELF_PROFILE, T0, userMsg } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { count, memoryDb } from "../../../../../support/database_fixture.ts";

const mapUser = ContactMapper.fromUser;
const mapZaloMessage = MessageMapper.fromZaloMessage;

function seeded() {
  const db = memoryDb();
  const accountId = new SaveAccountUseCase(db).upsertAccount(mapUser(SELF_PROFILE, "self"));
  const ingestor = new IngestPayloadUseCase(db, accountId);
  ingestor.message(mapZaloMessage(MSG.text(), "listen")); // "Chào anh, hôm nay trời đẹp quá! Đi Đà Nẵng không?"
  ingestor.message(mapZaloMessage(MSG.file(), "listen")); // "Hợp đồng thuê nhà.pdf"
  ingestor.message(mapZaloMessage(MSG.sticker(), "listen")); // no text → not indexed
  const repo = new MessageSearchRepository(db);
  // the repository takes an FTS expression; the usecase builds it from the user's words
  const q = { searchMessages: (words: string, ...rest: [number?, boolean?]) => {
    const fts = SearchQueryService.toFtsQuery(words);
    return fts ? repo.searchMessages(fts, ...rest) : [];
  } };
  return { db, q, ingestor };
}

const ids = (rows: Array<Record<string, unknown>>) => rows.map((r) => Number(r.id));

test("search with and without Vietnamese diacritics, including đ/Đ", () => {
  const { q } = seeded();
  for (const query of ["đẹp", "dep", "DEP", "trời đẹp", "troi dep", "Đà Nẵng", "da nang", "hop dong", "hợp đồng", "chao"]) {
    assert.equal(q.searchMessages(query).length, 1, `query "${query}" should match exactly one message`);
  }
  assert.equal(q.searchMessages("xyz không có").length, 0);
  // prefix match on the last token
  assert.equal(q.searchMessages("nan").length, 1);
});

test("only messages with text are indexed", () => {
  const { db } = seeded();
  assert.equal(count(db, "messages"), 3);
  assert.equal(count(db, "messages_fts"), 2);
});

test("triggers keep FTS in sync on update and delete", () => {
  const { db, q, ingestor } = seeded();
  const id = ids(q.searchMessages("dep"))[0];
  // edit via a re-delivered message with new content
  ingestor.message(mapZaloMessage(userMsg("8000000000001", { content: "Mưa to quá, ở nhà thôi" }), "listen"));
  assert.equal(q.searchMessages("dep").length, 0);
  assert.deepEqual(ids(q.searchMessages("mua to")), [id ?? -1]);
  db.prepare("DELETE FROM messages WHERE id = ?").run(id ?? -1);
  assert.equal(q.searchMessages("mua").length, 0);
  assert.equal(count(db, "messages_fts"), 1);
});

test("filters: conversation thread type, sender, [since, until), and newest-first order", () => {
  const { db, ingestor } = seeded();
  ingestor.message(mapZaloMessage(MSG.selfText(), "listen")); // own, "Đi chứ, đặt vé nhé", T0 + 1 min
  ingestor.message(mapZaloMessage(MSG.groupText(), "listen")); // FRIEND_A in a group, "... họp gia đình nhé", T0 + 10 min
  ingestor.message(mapZaloMessage(MSG.reply(), "listen")); // own, "Ok, cuối tuần nhé", T0 + 8 min
  const repo = new MessageSearchRepository(db);
  const fts = SearchQueryService.toFtsQuery("nhe");
  const texts = (rows: Array<Record<string, unknown>>) => rows.map((r) => String(r.content_text));
  assert.equal(repo.searchMessages(fts).length, 3);
  assert.deepEqual(texts(repo.searchMessages(fts, 20, true, { threadType: "group" })), ["@Lê Khách tối nay họp gia đình nhé"]);
  assert.deepEqual(texts(repo.searchMessages(fts, 20, true, { threadType: "user", order: "newest" })), ["Ok, cuối tuần nhé", "Đi chứ, đặt vé nhé"]);
  assert.deepEqual(texts(repo.searchMessages(fts, 20, true, { senderZaloUid: FRIEND_A })), ["@Lê Khách tối nay họp gia đình nhé"]);
  assert.deepEqual(texts(repo.searchMessages(fts, 20, true, { senderZaloUid: OWN_ID, order: "newest" })), ["Ok, cuối tuần nhé", "Đi chứ, đặt vé nhé"]);
  // since inclusive, until exclusive
  assert.deepEqual(texts(repo.searchMessages(fts, 20, true, { since: T0 + 480_000, until: T0 + 600_000 })), ["Ok, cuối tuần nhé"]);
  assert.deepEqual(texts(repo.searchMessages(fts, 20, true, { since: T0 + 480_000, order: "newest" })), ["@Lê Khách tối nay họp gia đình nhé", "Ok, cuối tuần nhé"]);
  assert.equal(repo.searchMessages(fts, 20, true, { senderZaloUid: "7001000000000000999" }).length, 0);
  // the newest order pages with an offset
  assert.deepEqual(texts(repo.searchMessages(fts, 1, true, { order: "newest", offset: 1 })), ["Ok, cuối tuần nhé"]);
});
