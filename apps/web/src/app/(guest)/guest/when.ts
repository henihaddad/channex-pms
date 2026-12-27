/** "Thu 13 Nov, 15:00" in the property's own time zone and the guest's language, from an instant. */
export function localWhen(iso: string, timeZone: string, locale: string): string {
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(new Date(iso));
}
