/**
 * Outcome of resolving an "id or name" argument (conversation, contact, group). A name that fits
 * several rows is never guessed: the caller gets the candidates and asks again with an id.
 */
export type Resolution<T> =
  | { status: "found"; value: T }
  | { status: "ambiguous"; candidates: T[] }
  | { status: "not_found" };

/** How many candidates an ambiguous lookup returns at most. */
export const MAX_CANDIDATES = 10;
