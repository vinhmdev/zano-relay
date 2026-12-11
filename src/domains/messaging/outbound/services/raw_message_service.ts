/** A zca-js TMessage-shaped raw payload (listener / cloud history); other sources lack these fields. */
export type RawTMessage = {
  msgId: string; cliMsgId: string; uidFrom: string; idTo: string; msgType: string; content: unknown; propertyExt?: unknown;
  ts: string | number; ttl?: number; st?: number; at?: number; cmd?: number;
};

const isRawTMessage = (v: unknown): v is RawTMessage => {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  return typeof r.msgId === "string" && typeof r.cliMsgId === "string" && typeof r.uidFrom === "string" && typeof r.msgType === "string" && r.ts !== undefined;
};

/** A letter or digit right after `@name` means the token is a longer name ("@An" inside "@Anh"). */
const NAME_CHAR = /[\p{L}\p{N}]/u;

/** Where `token` stands on its own in `text` at or after `from` (not followed by a letter or digit), or -1. */
function tokenIndex(text: string, token: string, from: number): number {
  let pos = text.indexOf(token, from);
  while (pos >= 0 && NAME_CHAR.test(text.charAt(pos + token.length))) pos = text.indexOf(token, pos + 1);
  return pos;
}

/** Reading stored Zalo payloads and `@name` tokens the way Zalo writes need them. */
export const RawMessageService = { isRawTMessage, tokenIndex } as const;
