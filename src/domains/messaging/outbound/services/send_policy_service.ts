import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";
import { REACTIONS, type ReactionName } from "../models/reaction_name_model.ts";

/** The conversations writes may target, as Zalo thread ids (names are bound to ids beforehand). */
export interface AllowedTargets {
  zaloThreadIds: ReadonlySet<string>;
}

/**
 * One `send.allowlist` entry (`raw` is trimmed): a Zalo thread id (digits), or a name with an
 * optional `user:` / `group:` prefix. There is no conversation_id entry: that is a row id of one
 * database, not stable across databases (review round 2, important 2).
 */
export type AllowlistEntry =
  | { kind: "id"; raw: string; zaloThreadId: string }
  | { kind: "name"; raw: string; name: string; threadType: ThreadType | null };

function parseEntry(input: string): AllowlistEntry | null {
  const raw = input.trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return { kind: "id", raw, zaloThreadId: raw };
  const m = /^(user|group):\s*(.+)$/.exec(raw);
  if (m?.[1] && m[2]) return { kind: "name", raw, name: m[2].trim(), threadType: m[1] as ThreadType };
  return { kind: "name", raw, name: raw, threadType: null };
}

/**
 * Whether the owner allowed writes to a conversation. Only Zalo thread ids match: a name can be
 * changed by other people (a group renamed to an allowlisted name), so a name entry is bound to an
 * id first, once, and only when exactly one conversation has the name. An empty list allows nothing.
 */
function isAllowed(allowed: AllowedTargets, t: { zaloThreadId: string }): boolean {
  return allowed.zaloThreadIds.has(t.zaloThreadId);
}

/** Rules about which writes are allowed and how they are spelled for Zalo. */
export const SendPolicyService = { isAllowed, parseEntry, reactionIcon: (n: ReactionName): string => REACTIONS[n] } as const;
