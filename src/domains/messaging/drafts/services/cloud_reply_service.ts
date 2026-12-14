import type { CloudCommand } from "../models/cloud_command_model.ts";
import { DraftRuleService } from "./draft_rule_service.ts";

/** Folded command words (owner decision 2026-12-12: exactly two commands). */
const SEND_WORDS = new Set(["ok"]);
const DISCARD_WORDS = new Set(["huy", "bo"]);
/**
 * The start of every message Zano-relay posts to "Cloud của tôi" (CloudNoticeService). A Cloud message that starts like
 * this is never read as the owner's reply, even when its msgId is unknown (a post whose answer from Zalo was lost).
 */
const OWN_POST_PATTERN = new RegExp(`^(Nháp [${DraftRuleService.SHORT_CODE_ALPHABET}]{${DraftRuleService.SHORT_CODE_LENGTH}}[ :·]|Zano-relay:)`);

/** Lower case, no diacritics (đ → d), spaces collapsed, trailing punctuation dropped: "Huỷ." → "huy", "OK!" → "ok". */
function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[đĐ]/g, "d").toLowerCase().replace(/\s+/g, " ").trim()
    .replace(/[.!?,;:]+$/u, "").trim();
}

/** The command an owner message is, or null when it is anything else ("oke", "gửi đi", a sentence, a question "ok?"). */
function command(text: string): CloudCommand | null {
  // a question ("ok?") is not consent: it gets the hint
  if (/\?\s*$/u.test(text)) return null;
  const folded = fold(text);
  if (SEND_WORDS.has(folded)) return "send";
  if (DISCARD_WORDS.has(folded)) return "discard";
  return null;
}

/** The short code a Zano-relay post names ("Nháp K7M · …", "Nháp K7M: đã gửi …"), or null for any other text. */
function codeInPost(text: string | null): string | null {
  if (text === null) return null;
  const m = new RegExp(`^Nháp ([${DraftRuleService.SHORT_CODE_ALPHABET}]{${DraftRuleService.SHORT_CODE_LENGTH}})[ :·]`).exec(text.trim());
  return m?.[1] ?? null;
}

const isOwnPost = (text: string): boolean => OWN_POST_PATTERN.test(text.trim());

/** Pure reading of the owner's replies in "Cloud của tôi" (ADR-0007 §7.3, "Cloud review, as built"). */
export const CloudReplyService = { fold, command, codeInPost, isOwnPost } as const;
