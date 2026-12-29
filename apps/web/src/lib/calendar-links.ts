import type { CalendarRead, CalendarSite } from "@pms/core";
import type {
  CalendarLinkView,
  CalendarNights,
  LinkProblem,
  StayHere,
} from "@/server/calendar-links";
import { elapsed, listed } from "./format";

/**
 * Linked calendars in words (spec 06 §6.7a), once for the list, the page of a link, the look at what
 * a calendar would do before it is linked, and the API.
 */
export type SayLinks = (key: string, values?: Record<string, string | number>) => string;

/** Why an address cannot be linked, or a calendar cannot be read. */
export const problemText = (problem: LinkProblem, site: string | null, t: SayLinks): string =>
  t(`problems.${problem}`, { site: site ?? t("otherSite") });

/** What a sentence about a range of nights needs of it. */
type Nights = Pick<CalendarNights, "kind" | "outcome" | "same" | "double">;

/** The rooms are wanted by more guests than there are beds for, or they are closed here. */
export type Trouble = "shut" | "clash" | "tooMany";
export const troubleOf = (n: Nights, rooms: number): Trouble | null =>
  n.double === null ? null : n.double.kind === "closed" ? "shut" : rooms > 1 ? "tooMany" : "clash";

const guestName = (s: StayHere, t: SayLinks): string => s.guest?.short ?? t("nights.someGuest");

/** What a range does to the calendar here. */
export function doesText(n: Nights, rooms: number, t: SayLinks, locale: string): string {
  const does = (k: string, values?: Record<string, string>): string =>
    t(`nights.does.${k}`, values);
  const trouble = troubleOf(n, rooms);
  if (trouble) {
    const names = [
      ...n.double!.ours.map((s) => guestName(s, t)),
      ...n.double!.others.map((site) => t("nights.guestOf", { site })),
    ];
    return does(trouble, { guest: listed([...new Set(names)], locale) });
  }
  if (n.outcome === "left") return does("left");
  if (n.outcome === "same") {
    if (!n.same) return does("same");
    return n.same.guest ? does("sameAs", { guest: n.same.guest.short }) : does("sameStay");
  }
  if (rooms > 1) return does("addsRoom");
  return does(n.kind === "stay" ? "addsStay" : "adds");
}

/** The same nights with those the site only keeps closed left open here, as the host may choose. */
export const withoutClosed = <N extends Nights>(nights: readonly N[]): N[] =>
  nights.map((n) =>
    n.kind === "closed" && n.outcome === "adds" ? { ...n, outcome: "left" as const } : n,
  );

const SUMS = ["shut", "clash", "stays", "taken", "closed", "open", "same", "gone"] as const;
export type Sum = (typeof SUMS)[number];
const KIND_SUM = { stay: "stays", taken: "taken", closed: "closed" } as const;

/** What linking a calendar comes to, before anybody reads a list: what needs a hand first. */
export function sumsOf(nights: readonly Nights[], gone: number): Array<{ key: Sum; n: number }> {
  const sum = (n: Nights): Sum => {
    if (n.double) return n.double.kind === "closed" ? "shut" : "clash";
    if (n.outcome === "left") return "open";
    return n.outcome === "same" ? "same" : KIND_SUM[n.kind];
  };
  const of = nights.map(sum);
  return SUMS.map((key) => ({
    key,
    n: key === "gone" ? gone : of.filter((k) => k === key).length,
  })).filter((s) => s.n > 0);
}

/** "just now", "4 min ago". */
export function agoText(iso: string, now: Date, locale: string, t: SayLinks): string {
  return now.getTime() - Date.parse(iso) < 60_000
    ? t("justNow")
    : t("ago", { time: elapsed(iso, now, locale) });
}

/**
 * Whether our calendar arrives there. A site that read it yesterday and not since has most likely lost
 * it; in a calendar of the host's own nothing is sold, so it is theirs to say whether it should.
 */
export type Fetched = "fine" | "late" | "never" | "optional";
const LATE_HOURS = 24;
export function fetchedStanding(
  { fetchedAt, sells }: Pick<CalendarLinkView, "fetchedAt" | "sells">,
  now: Date,
): Fetched {
  if (fetchedAt === null) return sells ? "never" : "optional";
  return sells && now.getTime() - Date.parse(fetchedAt) > LATE_HOURS * 3_600_000 ? "late" : "fine";
}
export const toFinish = (fetched: Fetched): boolean => fetched === "never" || fetched === "late";

/** Sites whose menus we can describe. */
export const GUIDES = ["airbnb", "booking_com", "vrbo", "google", "other"] as const;
export type Guide = (typeof GUIDES)[number];
export const guideFor = (site: CalendarSite): Guide => GUIDES.find((g) => g === site) ?? "other";

const GUIDE_NAMES: Record<Exclude<Guide, "other">, string> = {
  airbnb: "Airbnb",
  booking_com: "Booking.com",
  vrbo: "Vrbo",
  google: "Google Calendar",
};
export const guideName = (g: Guide, t: SayLinks): string =>
  g === "other" ? t("guide.other") : GUIDE_NAMES[g];

/** `get`: where their address is. `give`: where ours goes. One step per line. */
export const guideSteps = (what: "get" | "give", g: Guide, t: SayLinks): string[] =>
  t(`guide.${what}.${g}`).split("\n");

/** What was in a calendar and is not read, so that nobody has to wonder. */
export const leftOutLines = (left: CalendarRead["left"] | null, t: SayLinks): string[] =>
  left === null
    ? []
    : (["ours", "repeating", "withoutNight", "unreadable", "tooMany"] as const)
        .filter((k) => left[k] > 0)
        .map((k) => t(`leftOut.${k}`, { n: left[k] }));
