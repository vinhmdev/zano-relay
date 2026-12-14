-- 0014: a log of the notices and digests Zano-relay posted to "Cloud của tôi" (messaging/drafts, ADR-0007 "Cloud review,
-- as built"), for the notice cap: 5 per 10 minutes and 20 per hour. 0013 counted them from the drafts' current notice
-- ids, which lost a post each time a draft's notice was posted again, its text was edited, or Cloud was unlinked.
-- Rows older than a day are dropped when a new one is written (the cap looks back one hour).

CREATE TABLE cloud_notice_posts (
    id          INTEGER PRIMARY KEY,
    account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    -- notice: one draft's notice (first or posted again); digest: one post naming several drafts
    kind        TEXT    NOT NULL CHECK (kind IN ('notice', 'digest')),
    posted_at   INTEGER NOT NULL
) STRICT;

CREATE INDEX ix_cloud_notice_posts_account_at ON cloud_notice_posts (account_id, posted_at);
