/** Fold text the same way the FTS triggers do (đ/Đ → d/D); unicode61 handles the tone marks. */
function foldForSearch(text: string): string {
  return text.replace(/đ/g, "d").replace(/Đ/g, "D");
}

/** Turn free user text into a safe FTS5 query: every token quoted, AND-ed, last token prefix-matched. */
function toFtsQuery(input: string): string {
  const tokens = foldForSearch(input).split(/\s+/).map((t) => t.replace(/"/g, "")).filter(Boolean);
  return tokens.map((t, i) => `"${t}"${i === tokens.length - 1 ? "*" : ""}`).join(" ");
}

/** Accent-insensitive full-text query building (no FTS syntax injection). */
export const SearchQueryService = { foldForSearch, toFtsQuery } as const;
