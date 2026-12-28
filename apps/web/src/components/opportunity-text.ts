import type { Opportunity, OpportunityCard, OpportunityLine } from "@pms/core";
import { channelName } from "../lib/channels";
import { dayMonth, day, money } from "../lib/format";
import { roughMoney, type Say } from "./smart-pricing-text";

/**
 * Opportunities in words (spec 11 §11.8). The page, the home card and the API say the same
 * sentence about the same line, so the wording lives here and nowhere else.
 */

const num = (v: unknown): number => Number(v ?? 0);
const total = (items: readonly Opportunity[], field: string): number =>
  items.reduce((n, o) => n + num(o.detail[field]), 0);

/**
 * "27–28 Dec", "31 Dec – 2 Jan", "9 Jan": first and last night, both included. Put together
 * from parts, because `formatRange` uses other spaces in a browser than on the server.
 */
export function nightRange(from: string, to: string, locale: string): string {
  if (from === to) return dayMonth(from, locale);
  if (from.slice(0, 7) !== to.slice(0, 7))
    return `${dayMonth(from, locale)} – ${dayMonth(to, locale)}`;
  const f = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  const parts = (iso: string) => f.formatToParts(new Date(`${iso}T00:00:00Z`));
  const first = parts(from).find((p) => p.type === "day")?.value ?? "";
  return parts(to)
    .map((p) => (p.type === "day" ? `${first}–${p.value}` : p.value))
    .join("");
}

/** The number in a card's title: nights, bookings, reviews, or the listings it is about. */
export function cardCount(kind: Opportunity["kind"], items: readonly Opportunity[]): number {
  if (kind === "blocked_nights" || kind === "closed_nights" || kind === "no_price")
    return total(items, "nights");
  if (kind === "balance_due") return total(items, "bookings");
  if (kind === "reviews") return total(items, "waiting");
  return items.length;
}

export const cardItems = (card: OpportunityCard): Opportunity[] =>
  card.lines.flatMap((l) => l.items);

export const cardTitle = (card: OpportunityCard, t: Say): string =>
  t(`cards.${card.kind}.title`, { n: cardCount(card.kind, cardItems(card)) });

export const cardWhy = (card: OpportunityCard, t: Say): string =>
  t(`cards.${card.kind}.why`, { off: num(cardItems(card)[0]?.detail.off) });

/** "€6,421", or "€6,421 + £300" where the account sells in two currencies. */
export const cardMoney = (card: OpportunityCard, locale: string): string =>
  card.totals
    .map((x) => {
      const text =
        card.value === "due"
          ? money(x.valueMinor, x.currency, locale)
          : roughMoney(x.valueMinor, x.currency, locale);
      return card.value === "increase" ? `+${text}` : text;
    })
    .join(" + ");

/** What one listing's line says, in one or two short parts. */
export function lineText(
  line: Pick<OpportunityLine, "items" | "currency">,
  kind: Opportunity["kind"],
  t: Say,
  locale: string,
  today: string,
): string[] {
  const [first] = line.items;
  if (!first) return [];
  const d = first.detail;
  const say = (key: string, values?: Record<string, string | number>) =>
    t(`cards.${kind}.${key}`, values);
  switch (kind) {
    case "blocked_nights": {
      const rule = Math.max(...line.items.map((o) => num(o.detail.minStay)));
      return [say(rule > 0 ? "line" : "closed", { n: total(line.items, "nights"), rule })];
    }
    case "closed_nights":
      return [say("line", { n: total(line.items, "nights") })];
    case "smart_prices":
      return [
        say("line", { n: num(d.nights) }),
        ...(d.now && d.smart
          ? [
              say("average", {
                now: roughMoney(num(d.now), line.currency, locale),
                smart: roughMoney(num(d.smart), line.currency, locale),
                n: num(d.openNights),
              }),
            ]
          : []),
      ];
    case "behind_others":
      return [say("line", { booked: num(d.booked), nights: num(d.nights), usual: num(d.usual) })];
    case "balance_due":
      return [
        say(String(d.arrival) >= today ? "soon" : "here", {
          n: num(d.bookings),
          day: day(String(d.arrival), locale),
        }),
      ];
    case "no_price":
      return [say("line", { n: total(line.items, "nights"), day: day(first.by ?? today, locale) })];
    case "reviews":
      return [
        say("line", { n: num(d.waiting), score: num(d.lowest) }),
        ...(d.closes ? [say("closes", { day: day(String(d.closes), locale) })] : []),
      ];
    case "missing_channel":
      return [
        say("line", {
          channel: channelName(String(d.channel)),
          share: num(d.share),
          n: num(d.listings),
        }),
      ];
    case "no_guide":
      return [say("line")];
  }
}

/** The words on a line's link, for the kinds a person decides on another page. */
export const linkText = (
  line: Pick<OpportunityLine, "items">,
  kind: Opportunity["kind"],
  t: Say,
): string =>
  t(`cards.${kind}.link`, {
    n: total(line.items, "bookings"),
    channel: channelName(String(line.items[0]?.detail.channel ?? "")),
  });
