/** Nights and lists the way people write them, in the reader's language. */

const tag = (locale: string): string => (locale === "en" ? "en-GB" : locale);

export interface NightRange {
  from: string;
  to: string;
}

/** Consecutive nights as one range each, in order. */
export function stretches(nights: readonly string[]): NightRange[] {
  const out: NightRange[] = [];
  for (const night of nights) {
    const last = out.at(-1);
    if (last && Date.parse(night) - Date.parse(last.to) === 86_400_000) last.to = night;
    else out.push({ from: night, to: night });
  }
  return out;
}

/** "Fri 2 Jan", "Fri 2 to Sat 3 Jan". */
export function nightsWords(g: NightRange, locale: string): string {
  const f = new Intl.DateTimeFormat(tag(locale), {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  const from = new Date(`${g.from}T00:00:00Z`);
  const to = new Date(`${g.to}T00:00:00Z`);
  // a range over New Year would spell out both years, which nobody asked for this close to it
  const words =
    g.from === g.to
      ? f.format(from)
      : from.getUTCFullYear() === to.getUTCFullYear()
        ? f.formatRange(from, to)
        : `${f.format(from)} – ${f.format(to)}`;
  // browsers and the server put different spaces around the dash of a range
  return words.replace(/\s/g, " ");
}

/**
 * "Ana, Tom and Luis". In a language written from right to left every item keeps its own direction,
 * so that Latin names stay in order around the word for "and".
 */
export const listWords = (items: readonly string[], locale: string): string =>
  new Intl.ListFormat(tag(locale), { type: "conjunction" }).format(
    locale === "ar" ? items.map((x) => `\u2068${x}\u2069`) : items,
  );
