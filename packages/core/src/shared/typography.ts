/**
 * French sets a space before ":", ";", "?" and "!" and inside "« »", and never breaks the line
 * there. The sentences are written with plain spaces, which nobody can mistype; this makes them
 * hold, so that no line on a phone starts with a colon.
 */
export const frenchSpacing = (text: string): string =>
  text.replace(/ (?=[:;?!»](?!:))/g, "\u00a0").replace(/« /g, "«\u00a0");

/**
 * A stretch of days as the language writes it, the same on every machine: servers and browsers
 * disagree about the thin spaces around the dash, and old mailboxes show them as boxes. Two days
 * of one month need no space at all ("14–17 Nov", "30 Dec 2026 – 2 Jan 2027").
 */
export const plainRange = (f: Intl.DateTimeFormat, from: Date, to: Date): string =>
  f
    .formatRange(from, to)
    .replace(/[\u2009\u202f]/g, " ")
    .replace(/^(\d{1,2}) – (?=\d)/, "$1–");
