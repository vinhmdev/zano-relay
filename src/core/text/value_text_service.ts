/**
 * Convert an unknown scalar from a Zalo payload or a SQLite row into text.
 * Objects are JSON-encoded instead of becoming "[object Object]".
 */
function asText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "bigint" || typeof v === "boolean") return v.toString();
  return JSON.stringify(v);
}

/** Like asText but empty strings become null. */
function nonEmptyText(v: unknown): string | null {
  const s = asText(v);
  return s === null || s === "" ? null : s;
}

export const ValueTextService = { asText, nonEmptyText } as const;
