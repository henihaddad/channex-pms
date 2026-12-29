const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * "24–26 dec", "24 dec", "dec 24" → the first night as ISO, the next time that day comes. The day
 * before counts as well: it is still today in the Americas when UTC has moved on.
 */
export function typedNight(text: string, now: Date): { iso: string | null; rest: string } {
  const m =
    /(\d{1,2})(?:\s*[-–]\s*\d{1,2})?\s+([a-zé]{3,})/i.exec(text) ??
    /([a-zé]{3,})\s+(\d{1,2})/i.exec(text);
  if (!m) return { iso: null, rest: text };
  const [night, name] = /^\d/.test(m[1]!) ? [m[1]!, m[2]!] : [m[2]!, m[1]!];
  const month = MONTHS.indexOf(name.slice(0, 3).toLowerCase());
  if (month < 0) return { iso: null, rest: text };
  const from = new Date(now.getTime() - 86_400_000);
  from.setUTCHours(0, 0, 0, 0);
  const inYear = (year: number) => new Date(Date.UTC(year, month, Number(night)));
  const thisYear = inYear(from.getUTCFullYear());
  const at = thisYear < from ? inYear(from.getUTCFullYear() + 1) : thisYear;
  return {
    iso: at.toISOString().slice(0, 10),
    rest: text.replace(m[0], " ").replace(/\s+/g, " ").trim(),
  };
}
