/** What somebody reads: one language, or several with the one they like best first. */
export type Reads = string | readonly string[] | null | undefined;

/** The two letters of each language, in the order given: "pt-PT, en" is `["pt", "en"]`. */
export function readLanguages(reads: Reads): string[] {
  const given = typeof reads === "string" ? [reads] : (reads ?? []);
  return [...new Set(given.map((l) => l.trim().slice(0, 2).toLowerCase()).filter(Boolean))];
}
