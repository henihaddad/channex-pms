import type { CalendarProblem, CalendarSite, EntryKind, EntryOutcome } from "@pms/core";
import { elapsed } from "../lib/format";

/**
 * Calendar links in words (spec 06 §6.7a), once for the list, the page of a link, the preview
 * before anything is linked, and the API.
 */
export type SayLinks = (key: string, values?: Record<string, string | number>) => string;

/** One range of nights in a site's calendar, as far as its words need it. */
interface Nights {
  kind: EntryKind;
  outcome: EntryOutcome;
  settled: boolean;
  stay: { guest: string } | null;
}

/** Why an address cannot be linked, or a calendar cannot be read. */
export type AnyProblem =
  | CalendarProblem
  | "empty"
  | "not_address"
  | "private"
  | "credentials"
  | "guest_page"
  | "own_address"
  | "already_linked";

export const problemText = (problem: AnyProblem, site: string | null, t: SayLinks): string =>
  t(`problems.${problem}`, { site: site ?? t("otherSite") });

/** What a range does to the calendar here. */
export function doesText(n: Nights, t: SayLinks): string {
  if (n.outcome === "left") return t("nights.does.left");
  if (n.outcome === "clash") return t("nights.does.clash", { guest: guestName(n, t) });
  if (n.outcome === "same")
    return n.stay ? t("nights.does.sameAs", { guest: guestName(n, t) }) : t("nights.does.same");
  return t(n.kind === "stay" ? "nights.does.addsStay" : "nights.does.adds");
}

const guestName = (n: Nights, t: SayLinks): string => n.stay?.guest || t("nights.someGuest");

/** "just now", "4 min ago". */
export function agoText(iso: string, now: Date, locale: string, t: SayLinks): string {
  return now.getTime() - Date.parse(iso) < 60_000
    ? t("justNow")
    : t("ago", { time: elapsed(iso, now, locale) });
}

/** A site that read our calendar yesterday and not since has most likely lost it. */
export type Fetched = "fine" | "late" | "never";
const LATE_HOURS = 24;
export const fetchedStanding = (iso: string | null, now: Date): Fetched =>
  iso === null
    ? "never"
    : now.getTime() - Date.parse(iso) > LATE_HOURS * 3_600_000
      ? "late"
      : "fine";

/** Sites whose menus we can describe. */
export const GUIDES = ["airbnb", "booking_com", "vrbo", "google", "other"] as const;
export type Guide = (typeof GUIDES)[number];
export const guideFor = (site: CalendarSite): Guide =>
  (GUIDES as readonly string[]).includes(site) ? (site as Guide) : "other";

export const guideName = (g: Guide, t: SayLinks): string =>
  g === "other" ? t("guide.other") : GUIDE_NAMES[g];
const GUIDE_NAMES: Record<Exclude<Guide, "other">, string> = {
  airbnb: "Airbnb",
  booking_com: "Booking.com",
  vrbo: "Vrbo",
  google: "Google Calendar",
};

/** `get`: where their address is. `give`: where ours goes. One step per line. */
export const guideSteps = (what: "get" | "give", g: Guide, t: SayLinks): string[] =>
  t(`guide.${what}.${g}`).split("\n");

/** What was in a calendar and is not read, so that nobody has to wonder. */
export function leftOutLines(
  left: {
    ours: number;
    repeating: number;
    withoutNight: number;
    unreadable: number;
    tooMany: number;
  } | null,
  t: SayLinks,
): string[] {
  if (!left) return [];
  return (["ours", "repeating", "withoutNight", "unreadable", "tooMany"] as const).flatMap((k) =>
    left[k] > 0 ? [t(`leftOut.${k}`, { n: left[k] })] : [],
  );
}
