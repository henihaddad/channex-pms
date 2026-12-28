/**
 * French sets a space before ":", ";", "?" and "!" and inside "« »", and never breaks the line
 * there. The sentences are written with plain spaces, which nobody can mistype; this makes them
 * hold, so that no line on a phone starts with a colon.
 */
export const frenchSpacing = (text: string): string =>
  text.replace(/ (?=[:;?!»](?!:))/g, "\u00a0").replace(/« /g, "«\u00a0");

/**
 * French writes the first day of a month "1er janvier"; the formats of its locale say "1 janvier".
 * Takes a day or a stretch of days as text, and leaves every other language alone.
 */
export const firstOfMonth = (text: string, locale: string): string =>
  /^fr\b/i.test(locale)
    ? text.replace(/(^|[^\d\p{L}])1(?=\s*[–→]|\s\p{L})/gu, (_, before: string) => `${before}1er`)
    : text;

/** A day as the language writes it, from a format that shows the day of the month. */
export const plainDate = (f: Intl.DateTimeFormat, at: Date): string =>
  firstOfMonth(f.format(at), f.resolvedOptions().locale);

/**
 * A stretch of days as the language writes it, the same on every machine: servers and browsers
 * disagree about the thin spaces around the dash, and old mailboxes show them as boxes. Two days
 * of one month need no space at all ("14–17 Nov", "30 Dec 2026 – 2 Jan 2027").
 */
export const plainRange = (f: Intl.DateTimeFormat, from: Date, to: Date): string =>
  firstOfMonth(
    f
      .formatRange(from, to)
      .replace(/[\u2009\u202f]/g, " ")
      .replace(/^(\d{1,2}) – (?=\d)/, "$1–"),
    f.resolvedOptions().locale,
  );
