/**
 * The two commands the owner answers a draft notice with in "Cloud của tôi" (owner decision 2026-12-12, ADR-0007
 * "Cloud review, as built"): `send` ("ok") sends the draft as the notice shows it; `discard` ("huỷ", "huy", "bỏ", "bo")
 * discards it. Case and diacritics do not matter. Anything else is not a command: nothing is sent.
 */
export type CloudCommand = "send" | "discard";
