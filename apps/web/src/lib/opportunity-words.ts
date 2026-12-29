import type { CurrencyTotal, OpportunityKind } from "@pms/core";
import type { PressView, Spotted, Taken } from "@/server/opportunities";
import { asWritten, channelLabel, colon, day, firstNightRuns, roughMoney } from "./format";

/** Opportunities in words (spec 11 §11.8), the same on their page, in what a press says and on Today. */
export type Say = (key: string, values?: Record<string, string | number>) => string;

/** So many one press may do: more than this is no longer something a person looked at. */
export const DO_ALL = 25;

/** Two runs of nights are named, the rest is counted: a row is one line. */
const RUNS = 2;

/** "€1,240", or "€1,240 · $300": two currencies are never added. */
export const amounts = (totals: readonly CurrencyTotal[], locale: string): string =>
  totals
    .filter((x) => x.amountMinor > 0)
    .map((x) => roughMoney(x.amountMinor, x.currency, locale))
    .join(" · ");

/** What an amount is: a channel's comes every month, that of free nights once and at most. */
export function worth(
  kind: OpportunityKind,
  totals: readonly CurrencyTotal[],
  t: Say,
  locale: string,
): string | null {
  const amount = amounts(totals, locale);
  if (amount === "") return null;
  return t(kind === "channel_missing" ? "aMonth" : "upTo", { amount });
}

/** A guest inside a sentence: without a name on file it says "the guest" in the right place. */
export const called = (name: string): { named: "yes" | "no"; name: string } => ({
  named: name === "" ? "no" : "yes",
  name,
});

/** The nights and what keeps them from being booked, in one line. */
export function lineWords(o: Spotted, t: Say, locale: string): string[] {
  const f = o.facts;
  const n = o.nights.length;
  switch (f.kind) {
    case "extend":
      return [
        t("kind.extend.detail", {
          ...called(o.guest?.short ?? ""),
          day: day(f.departure, locale),
          n,
        }),
      ];
    case "channel_missing":
      return [
        t("kind.channel_missing.detail", {
          n: f.earners,
          amount: roughMoney(o.amountMinor, o.currency, locale),
          channel: channelLabel(f.channel),
        }),
      ];
    default: {
      const { text, left } = firstNightRuns(o.nights, RUNS, locale);
      const nights = left > 0 ? t("moreNights", { nights: text, n: left }) : text;
      if (f.kind === "closed") return [nights];
      const { minStay } = f;
      return [
        nights,
        f.kind === "gap"
          ? t("kind.gap.detail", { n: minStay })
          : t("kind.late_stay.detail", { usual: f.usual, n: minStay }),
      ];
    }
  }
}

/** Where the thing itself is to be seen. */
export const lookAt = ({
  facts: f,
  propertyId,
  nights,
}: Pick<Spotted, "facts" | "propertyId" | "nights">): string =>
  f.kind === "extend"
    ? `/reservations/${f.bookingId}`
    : f.kind === "channel_missing"
      ? `/properties/${propertyId}`
      : `/calendar?propertyId=${propertyId}&from=${nights[0]!}`;

/** Where a place gets a channel it is not on yet. */
export const connectAt = (propertyId: string, channel: string): string =>
  `/channels/new?propertyId=${propertyId}&channel=${channel}`;

/** The number on the button: how short a stay may be then, or how many nights open. */
export const pressedFor = ({ facts: f, nights }: Spotted): number =>
  f.kind === "gap" ? f.length : f.kind === "late_stay" ? f.usual : nights.length;

/** "Alfama Loft: 2 nights opened to shorter stays". */
const at = (place: string | null, places: number, did: string, t: Say, locale: string): string =>
  [place === null ? t("places", { n: places }) : asWritten([place], locale), did].join(
    colon(locale),
  );

/** What a press has just done, and what it left alone. */
export function takenWords(r: Taken, place: string, t: Say, locale: string): string {
  const did = t(`kind.${r.kind ?? "gap"}.did`, { n: r.nights });
  const said = [`${at(r.places === 1 ? place : null, r.places, did, t, locale)}.`];
  if (r.changed > 0) said.push(t("said.changed", { n: r.changed }));
  return said.join(" ");
}

/** The same in the list of what was done, with who was asked. */
export const didWords = (p: PressView, t: Say, locale: string): string =>
  at(
    p.place,
    p.places,
    p.guest === null
      ? t(`kind.${p.kind}.did`, { n: p.nights })
      : t("kind.extend.did", called(p.guest)),
    t,
    locale,
  );

/** What came of it: how many of the nights sold since, and for how much. */
export function soldWords(p: PressView, t: Say, locale: string): string {
  if (p.waiting) return t("done.waiting");
  if (p.soldNights === 0) return t("done.none");
  return t("done.sold", {
    sold: p.soldNights,
    n: p.nights,
    amount: amounts(p.sold, locale),
  });
}
