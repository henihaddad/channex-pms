import { written } from "@/lib/format";

/** "Thu 13 Nov, 15:00" in the property's own time zone and the guest's language, from an instant. */
export const localWhen = (iso: string, timeZone: string, locale: string): string =>
  written(
    new Date(iso),
    {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      timeZone,
    },
    locale,
  );
