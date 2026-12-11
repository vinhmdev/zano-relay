-- 0011: drafts (messaging/drafts, ADR-0007 §7, §14).
-- A draft is a text reply an agent proposes for one conversation (MCP create_draft). The owner reviews it on the
-- config page and sends it (origin owner_ui), edits it first, or discards it; the agent can revise or withdraw it while
-- it is pending. Agents never send or approve a draft. A pending draft expires 24 h after it was created.
--
-- Not built yet, columns kept for them (ADR-0007 §7.2 to §7.4): the notice in Zalo "Cloud của tôi" and the owner's
-- reply there (short_code, cloud_*), the grace period (send_after) and the drafts that close themselves
-- (discard_reason owner_replied, blocked).
--
-- send_attempts gains origin (who asked: an agent over MCP, or the owner on the page) and draft_id. Plain ADD COLUMN:
-- no CHECK of the table changes, so no rebuild.

CREATE TABLE drafts (
    id                        INTEGER PRIMARY KEY,
    account_id                INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    -- the conversation as the page shows it; the target itself is (thread_type, zalo_thread_id), which never changes
    conversation_id           INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    thread_type               TEXT    NOT NULL CHECK (thread_type IN ('user', 'group')),
    zalo_thread_id            TEXT    NOT NULL,
    -- the conversation's name when the draft was made (names change)
    target_label              TEXT    NOT NULL,
    status                    TEXT    NOT NULL CHECK (status IN ('pending', 'approved', 'sending', 'sent', 'failed', 'discarded', 'expired')),
    -- the text that is (or was) sent; differs from original_text when the owner edited it before sending
    text                      TEXT    NOT NULL,
    -- the agent's latest version (create_draft, edit_draft)
    original_text             TEXT    NOT NULL,
    -- JSON array of the mention entries (member name or Zalo uid), resolved when the draft is sent
    mentions_json             TEXT    NOT NULL DEFAULT '[]',
    quote_message_id          INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    in_response_to_message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    trigger_kind              TEXT    NOT NULL DEFAULT 'direct' CHECK (trigger_kind IN ('direct', 'mention', 'needs_answer')),
    -- the agent's why
    reason                    TEXT,
    created_via               TEXT    NOT NULL DEFAULT 'create_draft' CHECK (created_via IN ('create_draft', 'send_message')),
    -- the MCP client's name (clientInfo.name), when it gave one
    client_label              TEXT,
    -- +1 on every change; writes send the version they read and lose on a mismatch
    version                   INTEGER NOT NULL DEFAULT 1,
    created_at                INTEGER NOT NULL,
    updated_at                INTEGER NOT NULL,
    expires_at                INTEGER NOT NULL,
    -- 3 characters, unique among the account's open drafts (for the Cloud notice, ADR-0007 §7.2)
    short_code                TEXT    NOT NULL,
    cloud_notice_status       TEXT    NOT NULL DEFAULT 'none' CHECK (cloud_notice_status IN ('none', 'sent', 'digest', 'failed')),
    cloud_msg_id              TEXT,
    cloud_cli_msg_id          TEXT,
    cloud_reply_msg_id        TEXT,
    send_after                INTEGER,
    decided_at                INTEGER,
    decided_via               TEXT    CHECK (decided_via IN ('owner_ui', 'owner_zalo', 'mcp', 'auto', 'expiry')),
    discard_reason            TEXT    CHECK (discard_reason IN ('owner', 'agent', 'owner_replied', 'blocked', 'replaced')),
    -- free text given with a discard (the owner on the page, or the agent's discard_draft reason)
    discard_note              TEXT,
    send_attempt_id           INTEGER REFERENCES send_attempts(id) ON DELETE SET NULL
) STRICT;

CREATE INDEX ix_drafts_account_status_created ON drafts (account_id, status, created_at);
CREATE INDEX ix_drafts_conversation_status ON drafts (account_id, thread_type, zalo_thread_id, status);
-- a short code names one open draft of the account
CREATE UNIQUE INDEX ux_drafts_open_short_code ON drafts (account_id, short_code) WHERE status IN ('pending', 'approved', 'sending');
CREATE INDEX ix_drafts_cloud_msg ON drafts (cloud_msg_id) WHERE cloud_msg_id IS NOT NULL;
CREATE INDEX ix_drafts_cloud_cli_msg ON drafts (cloud_cli_msg_id) WHERE cloud_cli_msg_id IS NOT NULL;

ALTER TABLE send_attempts ADD COLUMN origin TEXT NOT NULL DEFAULT 'mcp' CHECK (origin IN ('mcp', 'owner_ui', 'owner_zalo', 'system'));
ALTER TABLE send_attempts ADD COLUMN draft_id INTEGER REFERENCES drafts(id) ON DELETE SET NULL;
