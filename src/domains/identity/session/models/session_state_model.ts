/**
 * What the saved session file says without logging in (`instances`, `instance status`; ADR-0005):
 * `saved` a real session is saved (only that: whether Zalo accepts it is the session check, QA F4; it was called
 * `logged_in` until QA f61147f finding 6) · `no_session` no file · `fake` written by a fake client (tests, QA) ·
 * `invalid` unreadable or incomplete.
 */
export type SessionState = "saved" | "no_session" | "fake" | "invalid";
