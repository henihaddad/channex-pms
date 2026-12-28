import { describe, expect, it } from "vitest";
import { OPPORTUNITY_KINDS, type Opportunity, type OpportunityFacts } from "@pms/core";
import type { OpportunityPress } from "@/server/opportunities";
import { nightsWords } from "@/lib/nights";
import { wayThere } from "@/lib/opportunity-link";
import { LOCALES, say as sayIn } from "@/test/say";
import { amounts, didWords, lineWords, whereWords, whichNights } from "./words";

const say = (locale = "en") => sayIn("opportunities", locale);
const FACTS: { [K in OpportunityFacts["kind"]]: Extract<OpportunityFacts, { kind: K }> } = {
  gap: { kind: "gap", length: 2, minStay: 3 },
  late_stay: { kind: "late_stay", usual: 2, minStay: 4 },
  closed: { kind: "closed" },
  soon: { kind: "soon", cutBps: 1000, averageMinor: 11_500, newMinor: 10_350 },
  low_price: { kind: "low_price", averageMinor: 9_000, newMinor: 11_000, lastYearMinor: 12_050 },
  busy: {
    kind: "busy",
    bookedPct: 85,
    around: "city",
    raiseBps: 1000,
    averageMinor: 6_600,
    newMinor: 7_300,
  },
  weekend: { kind: "weekend", weekendPct: 91, weekdayPct: 64, raiseBps: 1200 },
  extend: {
    kind: "extend",
    bookingId: "b1",
    threadId: null,
    arrival: "2026-12-26",
    departure: "2026-12-29",
  },
  rules: { kind: "rules", changes: 169 },
  channel_off: { kind: "channel_off", channel: "booking_com", connectionId: "c1" },
  channel_missing: { kind: "channel_missing", channel: "vrbo" },
  unpaid: { kind: "unpaid", bookingId: "b1", arrival: "2026-12-29" },
};
const NIGHTS = ["2027-01-01", "2027-01-02", "2027-01-04", "2027-01-08"];
const make = (kind: Opportunity["kind"], over: Partial<Opportunity> = {}): Opportunity => ({
  kind,
  key: kind,
  propertyId: "p1",
  roomTypeId: "r1",
  currency: "EUR",
  nights: ["rules", "unpaid", "channel_off", "channel_missing"].includes(kind) ? [] : NIGHTS,
  amountMinor: 129_840,
  chancePct: null,
  facts: FACTS[kind],
  changes: [],
  ...over,
});
const view = {
  guests: new Map([["b1", { first: "Karim", short: "Karim M.", language: "fr" }]]),
  listings: new Map([["p1", { title: "Loft", currency: "EUR", today: "2026-12-27" }]]),
};
const line = (kind: Opportunity["kind"], locale = "en", over: Partial<Opportunity> = {}) =>
  lineWords(make(kind, over), view, say(locale), locale);

describe("an opportunity in words", () => {
  it("has a line, a title and a button for every kind in every language", () => {
    for (const kind of OPPORTUNITY_KINDS)
      for (const locale of LOCALES) {
        const t = say(locale);
        const texts = [
          line(kind, locale),
          t(`kind.${kind}.title`),
          t(`kind.${kind}.why`),
          t(`kind.${kind}.act`, { n: 2, nights: "2", channel: "Vrbo" }),
        ];
        for (const text of texts)
          expect(text, `${kind} ${locale}`).not.toMatch(/[{}]|undefined|NaN|null/);
        expect(wayThere(make(kind))).toMatch(/^\/[a-z]/);
      }
  });

  it("says which nights and what is to be seen on them", () => {
    const first = nightsWords({ from: NIGHTS[0]!, to: NIGHTS[1]! }, "en");
    expect(line("gap")).toBe(`${first}, Mon 4 Jan, +1 more · Minimum stay 3 nights → 2 nights`);
    expect(line("closed", "en", { nights: NIGHTS.slice(0, 2) })).toBe(first);
    expect(line("busy", "en", { nights: NIGHTS.slice(3) })).toBe(
      "Fri 8 Jan · 85% of your listings in this city are booked · €66 → €73 a night",
    );
    expect(line("extend")).toBe("Karim M. leaves on Tue 29 Dec, then 4 nights free");
    expect(line("unpaid")).toBe("Karim M. arrives on Tue 29 Dec");
    expect(line("unpaid", "en", { facts: { ...FACTS.unpaid, arrival: "2026-12-25" } })).toBe(
      "Karim M. is here since Fri 25 Dec",
    );
    expect(line("channel_off")).toBe("Booking.com brought about €1,298 a month");
  });

  it("keeps a Latin name in one piece inside an Arabic sentence", () => {
    expect(line("extend", "ar")).toContain("\u2068Karim M.\u2069");
    expect(whichNights(NIGHTS, say("ar"), "ar")).toContain("،");
  });

  it("never adds two currencies", () => {
    const totals = [
      { currency: "EUR", amountMinor: 124_049 },
      { currency: "USD", amountMinor: 900 },
      { currency: "GBP", amountMinor: 0 },
    ];
    expect(amounts(totals, "en")).toBe("€1,240 · $9");
  });

  it("says what a press did, and where", () => {
    const item = (over: object) => ({
      propertyTitle: "Loft",
      nights: NIGHTS,
      facts: FACTS.busy,
      ...over,
    });
    const press = (kind: string, items: object[]) =>
      ({ kind, items }) as unknown as OpportunityPress;
    const busy = press("busy", [item({}), item({ propertyTitle: "Casa Azul" })]);
    expect(didWords(busy, view, say(), "en")).toBe("8 prices raised");
    expect(whereWords(busy, say())).toBe("2 listings");
    const asked = press("extend", [item({ facts: FACTS.extend })]);
    expect(didWords(asked, view, say(), "en")).toBe("Karim M. asked to stay longer");
    expect(didWords(asked, { guests: new Map() }, say(), "en")).toBe(
      "The guest asked to stay longer",
    );
    expect(whereWords(asked, say())).toBe("Loft");
  });
});
