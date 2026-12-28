import type { Opportunity } from "@pms/core";
import { channelNameOf } from "@/lib/channels";
import { day, percent, roughMoney } from "@/lib/format";
import type { OpportunityPress, OpportunityView } from "@/server/opportunities";
import { nightsWords, stretches } from "@/lib/nights";
import { estimate, type Say } from "../calendar/rules/words";

/** An opportunity in words (spec 11 §11.8), the same on its page, on Today and in the notice. */

type Amounts = ReadonlyArray<{ currency: string; amountMinor: number }>;
/** "€1,240", or "€1,240 · $300": two currencies are never added. */
export const amounts = (totals: Amounts, locale: string): string =>
  totals
    .filter((x) => x.amountMinor > 0)
    .map((x) => roughMoney(x.amountMinor, x.currency, locale))
    .join(" · ");

/** "Fri 2 to Sat 3 Jan, Mon 5 Jan +2 more". */
export function whichNights(nights: readonly string[], say: Say, locale: string): string {
  const all = stretches(nights);
  const shown = all.slice(0, 2).map((r) => nightsWords(r, locale));
  if (all.length > 2) shown.push(say("moreNights", { n: all.length - 2 }));
  return shown.join(locale === "ar" ? "، " : ", ");
}

const pct = (n: number, locale: string) => percent(n, { ratio: false, locale });

/** A guest inside a sentence. In Arabic a Latin name is set apart, or its full stop jumps to its front. */
const guestWords = (name: string | null | undefined, say: Say, locale: string): string =>
  name ? (locale === "ar" ? `\u2068${name}\u2069` : name) : say("theGuest");

/** Kinds whose line says when by itself: the nights in front of it would say it twice. */
const SAYS_WHEN = ["weekend", "extend"];

/** The nights and what is to be seen on them, in one line. */
export function lineWords(
  o: Opportunity,
  view: Pick<OpportunityView, "guests" | "listings">,
  say: Say,
  locale: string,
): string {
  const nights =
    o.nights.length > 0 && !SAYS_WHEN.includes(o.kind) ? whichNights(o.nights, say, locale) : "";
  return [nights, detailWords(o, view, say, locale)].filter(Boolean).join(" · ");
}

function detailWords(
  o: Opportunity,
  view: Pick<OpportunityView, "guests" | "listings">,
  say: Say,
  locale: string,
): string {
  const f = o.facts;
  const nights = (n: number) => say("nights", { n });
  const amount = (minor: number) => roughMoney(minor, o.currency, locale);
  const guest = (id: string) => guestWords(view.guests.get(id)?.short, say, locale);
  const change = (x: { averageMinor: number; newMinor: number }) =>
    say("perNight", { from: amount(x.averageMinor), to: amount(x.newMinor) });
  switch (f.kind) {
    case "gap":
      return say("kind.gap.detail", { from: nights(f.minStay), to: nights(f.length) });
    case "late_stay":
      return say("kind.late_stay.detail", { usual: nights(f.usual), min: nights(f.minStay) });
    case "closed":
      return "";
    case "soon":
      return change(f);
    case "low_price":
      return say("kind.low_price.detail", {
        from: amount(f.averageMinor),
        last: amount(f.lastYearMinor),
      });
    case "busy":
      return [say(`kind.busy.${f.around}`, { pct: pct(f.bookedPct, locale) }), change(f)].join(
        " · ",
      );
    case "weekend":
      return say("kind.weekend.detail", {
        weekend: pct(f.weekendPct, locale),
        weekday: pct(f.weekdayPct, locale),
      });
    case "extend":
      return say("kind.extend.detail", {
        guest: guest(f.bookingId),
        day: day(f.departure, locale),
        nights: nights(o.nights.length),
      });
    case "rules":
      return say("kind.rules.detail", {
        nights: nights(f.changes),
        amount: estimate(o.amountMinor, o.currency, locale),
      });
    case "channel_off":
    case "channel_missing":
      return say(`kind.${f.kind}.detail`, {
        channel: channelNameOf(f.channel),
        amount: amount(o.amountMinor),
      });
    case "unpaid": {
      const today = view.listings.get(o.propertyId)?.today ?? f.arrival;
      return say(f.arrival > today ? "kind.unpaid.arrives" : "kind.unpaid.here", {
        guest: guest(f.bookingId),
        day: day(f.arrival, locale),
      });
    }
  }
}

/** "5 prices lowered", "Ana S. asked to stay longer": what a press did. */
export function didWords(
  p: OpportunityPress,
  view: Pick<OpportunityView, "guests">,
  say: Say,
  locale: string,
): string {
  const facts = p.items[0]!.facts;
  if (facts.kind === "extend")
    return say("kind.extend.did", {
      guest: guestWords(view.guests.get(facts.bookingId)?.short, say, locale),
    });
  const n = p.items.reduce((sum, r) => sum + r.nights.length, 0);
  return say(`kind.${p.kind}.did`, { n });
}

/** The listing, or how many of them. */
export const whereWords = (p: OpportunityPress, say: Say): string => {
  const titles = [...new Set(p.items.map((r) => r.propertyTitle))];
  return titles.length === 1 ? titles[0]! : say("listings", { n: titles.length });
};
