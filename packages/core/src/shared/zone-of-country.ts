/** Where most people live, for the countries whose first zone in the list is somewhere else. */
const MOST_LIVE_IN: Readonly<Record<string, string>> = {
  AR: "America/Argentina/Buenos_Aires",
  AU: "Australia/Sydney",
  BR: "America/Sao_Paulo",
  CA: "America/Toronto",
  CL: "America/Santiago",
  CY: "Asia/Nicosia",
  ES: "Europe/Madrid",
  GL: "America/Godthab",
  KI: "Pacific/Tarawa",
  MH: "Pacific/Majuro",
  MN: "Asia/Ulaanbaatar",
  MX: "America/Mexico_City",
  PF: "Pacific/Tahiti",
  PG: "Pacific/Port_Moresby",
  PT: "Europe/Lisbon",
  RU: "Europe/Moscow",
  US: "America/New_York",
  UZ: "Asia/Tashkent",
  XK: "Europe/Belgrade",
};

/**
 * The time zone of a place of which only the country is known ("DE"), for a listing that comes
 * from somewhere that does not say. In a country with several it is the one most people live in.
 */
export function zoneOfCountry(country: string | null | undefined): string {
  const code = (country ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return "UTC";
  const locale = new Intl.Locale(`und-${code}`) as Intl.Locale & {
    getTimeZones?: () => string[];
    timeZones?: string[];
  };
  // a method in newer engines, a property in older ones
  const zones = locale.getTimeZones?.() ?? locale.timeZones ?? [];
  return MOST_LIVE_IN[code] ?? zones[0] ?? "UTC";
}
