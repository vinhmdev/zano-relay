/** Reading nullable columns of node:sqlite rows (values are null | number | bigint | string | Uint8Array). */
function textOrNull(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "bigint") return String(v);
  return null;
}

function intOrNull(v: unknown): number | null {
  if (typeof v === "number") return v;
  if (typeof v === "bigint" || typeof v === "string") return Number(v);
  return null;
}

/** Column value conversions shared by the repositories. */
export const SqlValueService = { textOrNull, intOrNull } as const;
