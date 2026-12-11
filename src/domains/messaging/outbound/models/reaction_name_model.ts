/** Zalo reaction names agents may use → zca-js `Reactions` values ("none" removes this account's reaction). */
export const REACTIONS = {
  heart: "/-heart", like: "/-strong", haha: ":>", wow: ":o", cry: ":-((", angry: ":-h", kiss: ":-*", tears_of_joy: ":')",
  dislike: "/-weak", love: ";xx", ok: "/-ok", thanks: "/-thanks", pray: "_()_", rose: "/-rose", broken_heart: "/-break", none: "",
} as const;

export type ReactionName = keyof typeof REACTIONS;
export const REACTION_NAMES = Object.keys(REACTIONS) as [ReactionName, ...ReactionName[]];
