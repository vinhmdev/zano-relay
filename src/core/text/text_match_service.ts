/**
 * Accent- and case-insensitive name matching for Vietnamese (and any Latin) text, used to resolve
 * "id or name" arguments. `đ` is folded to `d` explicitly: Unicode does not decompose it.
 */
function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * How well `query` matches `name` once both are folded: 3 exact, 2 prefix, 1 every query word
 * appears in the name, 0 no match.
 */
function matchScore(query: string, name: string | null | undefined): number {
  if (!name) return 0;
  const q = fold(query);
  const n = fold(name);
  if (!q) return 0;
  if (n === q) return 3;
  if (n.startsWith(q)) return 2;
  const words = n.split(" ");
  return q.split(" ").every((w) => words.some((x) => x.startsWith(w))) ? 1 : 0;
}

/** Diacritic-free, case-free name matching. */
export const TextMatchService = { fold, matchScore } as const;
