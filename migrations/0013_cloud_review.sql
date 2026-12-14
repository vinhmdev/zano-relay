-- 0013: draft review in Zalo "Cloud của tôi" (messaging/drafts and messaging/outbound, ADR-0007 §7.2 to §7.4,
-- "Cloud review, as built"). The daemon posts a notice per pending draft (or one digest above the cap) to the owner's
-- "Cloud của tôi" and reads his replies there. "Cloud của tôi" is a 1-1 thread with a Zalo-owned account, not the
-- account's own uid (Zalo refuses a send to the own uid, code 114, spike S1 on 2026-12-12), and its id is learnt from
-- the owner: he types a link code there once.
--
-- drafts.cloud_notice_at: when the draft's notice (or the digest that named it) went out; a command typed without a
-- quote within 30 minutes of a notice gets the "reply to the notice" hint.
-- drafts.cloud_notice_seen_message_id: the newest messages.id of the draft's conversation when its current notice was
-- written, so an "ok" never sends past a message the notice did not show (one stored while the notice waited to go out).
--
-- cloud_threads (messaging/outbound): the thread that is the account's "Cloud của tôi". Only Zano-relay's own posts
-- (origin system) may write there, and they may write nowhere else, and only once the owner confirmed on the page that
-- the linked thread is "Cloud của tôi" (the line typed in a person's chat would otherwise send that person the notices).
--
-- cloud_review_state (messaging/drafts): the link code waiting to be typed, and the last Cloud message the daemon looked
-- at, so a reply is acted on once even when the daemon restarts, and history stored later (a sync) is never replayed.

ALTER TABLE drafts ADD COLUMN cloud_notice_at INTEGER;
ALTER TABLE drafts ADD COLUMN cloud_notice_seen_message_id INTEGER;

-- Zano-relay tells its own posts in Cloud apart by result_msg_id, every few seconds
CREATE INDEX ix_send_attempts_result_msg ON send_attempts (result_msg_id) WHERE result_msg_id IS NOT NULL;

CREATE TABLE cloud_threads (
    account_id         INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    -- the 1-1 thread id of "Cloud của tôi" (thread type user)
    zalo_thread_id     TEXT    NOT NULL,
    -- messages.id of the owner's note with the link code
    linked_message_id  INTEGER,
    linked_at          INTEGER NOT NULL,
    -- when the owner confirmed on the page that this thread is "Cloud của tôi"; nothing is posted there before
    confirmed_at       INTEGER
) STRICT;

CREATE TABLE cloud_review_state (
    account_id         INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    -- the code the owner types in "Cloud của tôi" to link it, while not linked
    link_code          TEXT,
    link_requested_at  INTEGER,
    -- messages.id of the newest Cloud message already looked at
    last_message_id    INTEGER,
    updated_at         INTEGER NOT NULL
) STRICT;
