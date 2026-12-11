import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { ContactMapper } from "../../../../../../src/domains/directory/contacts/index.ts";
import { FRIEND_A, FRIENDS } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { count, one } from "../../../../../support/database_fixture.ts";
import { ingestSetup as setup } from "../../../../../support/ingest_fixture.ts";

const mapUser = ContactMapper.fromUser;

describe("entity upserts are idempotent", () => {
  test("same friend twice → one row; a changed field is updated", () => {
    const { db, contacts, accountId } = setup();
    const f = FRIENDS[0];
    assert.ok(f);
    const id1 = contacts.upsertContact(accountId, mapUser(f, "friend"));
    const id2 = contacts.upsertContact(accountId, mapUser(f, "friend"));
    assert.equal(id1, id2);
    assert.equal(count(db, "users", "zalo_uid = ?", FRIEND_A), 1);
    const before = one<{ updated_at: number }>(db, "SELECT updated_at FROM users WHERE id = ?", id1);
    contacts.upsertContact(accountId, mapUser({ ...f, displayName: "Đạt (Công ty)" }, "friend"));
    const after = one<{ display_name: string; updated_at: number; is_friend: number }>(db, "SELECT display_name, updated_at, is_friend FROM users WHERE id = ?", id1);
    assert.equal(after.display_name, "Đạt (Công ty)");
    assert.ok(after.updated_at > before.updated_at);
    assert.equal(after.is_friend, 1);
  });

  test("ensureUser never overwrites a known name; friend flag survives message-only upserts", () => {
    const { db, contacts, accountId } = setup();
    const f = FRIENDS[0];
    assert.ok(f);
    const id = contacts.upsertContact(accountId, mapUser(f, "friend"));
    contacts.ensureContact(accountId, FRIEND_A, "Tên khác trong nhóm");
    const row = one<{ display_name: string; is_friend: number; source: string }>(db, "SELECT display_name, is_friend, source FROM users WHERE id = ?", id);
    assert.deepEqual({ ...row }, { display_name: "Nguyễn Văn Đạt", is_friend: 1, source: "friend" });
  });
});
