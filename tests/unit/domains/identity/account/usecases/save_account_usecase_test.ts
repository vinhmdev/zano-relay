import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { ContactMapper } from "../../../../../../src/domains/directory/contacts/index.ts";
import { SELF_PROFILE } from "../../../../../fixtures/zalo_payload_fixture.ts";
import { count } from "../../../../../support/database_fixture.ts";
import { ingestSetup as setup } from "../../../../../support/ingest_fixture.ts";

const mapUser = ContactMapper.fromUser;

describe("entity upserts are idempotent", () => {
  test("account is unique per zalo uid and is also a 'self' user", () => {
    const { db, accounts } = setup();
    accounts.upsertAccount(mapUser(SELF_PROFILE, "self"));
    assert.equal(count(db, "accounts"), 1);
    assert.equal(count(db, "users", "source = 'self'"), 1);
  });
});
