/**
 * Whose clock a time zone is, in the reader's language: "Portugal", "New York", "تونس". People
 * know where they are, not what their zone is called.
 */
export function clockPlace(zone: string, locale: string): string {
  const city = (zone.split("/").at(-1) ?? zone).replace(/_/g, " ");
  try {
    const said =
      new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: "shortGeneric" })
        .formatToParts(new Date())
        .find((p) => p.type === "timeZoneName")?.value ?? "";
    // "Portugal Time", "heure : Portugal", "توقيت البرتغال"; anything else is a name for insiders
    const place = /^(.+) Time$/.exec(said)?.[1] ?? /^(?:heure\s?:\s?|توقيت )(.+)$/u.exec(said)?.[1];
    return place ?? city;
  } catch {
    return city;
  }
}
