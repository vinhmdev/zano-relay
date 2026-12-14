import { DraftConflictError, type Draft, type DraftStatus } from "../models/draft_model.ts";

/** Look-alike-free alphabet of the short code shown in a Cloud notice (ADR-0007 §7.2). */
const SHORT_CODE_ALPHABET = "ACDEFHJKMNPRTVWXY3479";
const SHORT_CODE_LENGTH = 3;

/** Statuses that may still change. */
const OPEN_STATUSES: readonly DraftStatus[] = ["pending", "approved", "sending"];

/** A code with at least one digit never reads as a word ("anh", "xem", "nay") when the owner types it in Cloud. */
const hasDigit = (code: string): boolean => /[0-9]/.test(code);

/**
 * A short code not in `taken`, with at least one digit, drawn with `random` (0 ≤ x < 1). 4348 such codes for at most a
 * few hundred open drafts; after 200 misses every code is tried in order, so it always ends while one is free.
 */
function shortCode(taken: ReadonlySet<string>, random: () => number): string {
  const draw = (): string => Array.from({ length: SHORT_CODE_LENGTH }, () => SHORT_CODE_ALPHABET.charAt(Math.floor(random() * SHORT_CODE_ALPHABET.length))).join("");
  for (let i = 0; i < 200; i++) {
    const code = draw();
    if (hasDigit(code) && !taken.has(code)) return code;
  }
  const n = SHORT_CODE_ALPHABET.length;
  for (let i = 0; i < n ** SHORT_CODE_LENGTH; i++) {
    const code = [Math.floor(i / (n * n)) % n, Math.floor(i / n) % n, i % n].map((k) => SHORT_CODE_ALPHABET.charAt(k)).join("");
    if (hasDigit(code) && !taken.has(code)) return code;
  }
  throw new Error("hết mã ngắn cho nháp đang mở");
}

/** The error for a change that lost (another tab, the agent, expiry): says what the draft is now. */
function conflictError(current: Pick<Draft, "id" | "status" | "version">, version: number): DraftConflictError {
  if (current.status !== "pending") return new DraftConflictError(`nháp ${current.id} không còn chờ duyệt (trạng thái: ${current.status})`);
  return new DraftConflictError(`nháp ${current.id} đã đổi (version ${current.version}, không phải ${version}); đọc lại rồi thử lại`);
}

/** Pure rules of drafts: open statuses, short codes, the conflict message. */
export const DraftRuleService = { shortCode, conflictError, OPEN_STATUSES, SHORT_CODE_ALPHABET, SHORT_CODE_LENGTH } as const;
