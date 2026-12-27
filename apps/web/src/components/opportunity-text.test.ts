import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import { findOpportunities, opportunityCards, type OpportunityFacts } from "@pms/core";
import en from "../messages/en.json";
import fr from "../messages/fr.json";
import ar from "../messages/ar.json";
import {
  cardItems,
  cardMoney,
  cardTitle,
  cardWhy,
  lineText,
  linkText,
  nightRange,
} from "./opportunity-text";
import type { Say } from "./smart-pricing-text";

const TODAY = "2026-12-27";
const at = { propertyId: "p1", listing: "Lagos Villa", currency: "EUR" };
const stuck = (date: string, rate: number) => ({ date, values: { rate, minStay: 4 } });
const facts: OpportunityFacts = {
  today: TODAY,
  runs: [
    {
      ...at,
      roomTypeId: "r1",
      plans: [
        { ratePlanId: "a", nights: [stuck("2026-12-30", 40_000), stuck("2026-12-31", 50_050)] },
      ],
    },
    {
      ...at,
      roomTypeId: "r2",
      plans: [
        {
          ratePlanId: "b",
          nights: [{ date: "2027-01-09", values: { rate: 10_000, closedToArrival: true } }],
        },
      ],
    },
  ],
  closed: [
    {
      ...at,
      roomTypeId: "r1",
      ratePlanIds: ["a"],
      from: "2027-02-01",
      to: "2027-02-02",
      nights: 2,
      askingMinor: 60_000,
    },
  ],
  unpriced: [{ ...at, roomTypeId: "r1", nights: 9, from: "2027-03-01" }],
  occupancy: [8, 20, 22, 24].map((booked, i) => ({
    ...at,
    propertyId: `o${String(i)}`,
    booked,
    open: 30 - booked,
    openAverageMinor: 10_000,
    ratePlanIds: ["a"],
    smartPricing: false,
  })),
  smart: [
    {
      ...at,
      ratePlanId: "a",
      nights: 41,
      openNights: 30,
      nowAverageMinor: 41_827,
      rulesAverageMinor: 47_947,
    },
  ],
  due: [
    { ...at, bookingId: "b1", arrival: "2026-12-26", dueMinor: 80_550 },
    { ...at, propertyId: "p2", bookingId: "b2", arrival: TODAY, dueMinor: 12_000 },
  ],
  reviews: [{ ...at, waiting: 3, lowest: 8, closesOn: "2026-12-30" }],
  channels: [1, 2, 3].map((i) => ({
    ...at,
    propertyId: `c${String(i)}`,
    connected: i === 3 ? ["airbnb"] : ["airbnb", "booking_com"],
    bookings: { airbnb: 20, booking_com: i === 3 ? 0 : 20 },
  })),
  noGuide: [at],
};
const cards = opportunityCards(findOpportunities(facts), TODAY);
const say = (messages: typeof en, locale: string) =>
  createTranslator({ locale, messages, namespace: "opportunities" }) as unknown as Say;

describe("opportunities in words", () => {
  const t = say(en, "en");
  const card = (kind: string) => cards.find((c) => c.kind === kind)!;
  const line = (kind: string, n = 0) => {
    const c = card(kind);
    return lineText(c.lines[n]!, c.kind, t, "en", TODAY);
  };

  it("says how many, what it is worth and why", () => {
    expect(cardTitle(card("blocked_nights"), t)).toBe("Open 3 nights nobody can book");
    expect(cardMoney(card("blocked_nights"), "en")).toBe("€1,001");
    expect(cardMoney(card("balance_due"), "en")).toBe("€925.50");
    expect(cardMoney(card("smart_prices"), "en")).toBe("+€1,836");
    expect(cardWhy(card("behind_others"), t)).toContain("10% off");
  });

  it("names the rule that keeps guests out", () => {
    const c = card("blocked_nights");
    expect(line("blocked_nights")).toEqual([
      "3 free nights in gaps shorter than the 4-night minimum",
    ]);
    const closed = { ...c.lines[0]!, items: cardItems(c).filter((o) => o.detail.minStay === 0) };
    expect(lineText(closed, c.kind, t, "en", TODAY)).toEqual([
      "1 free night, but arrivals or departures are closed on the day that counts",
    ]);
  });

  it("puts the numbers behind each line in a sentence", () => {
    expect(line("smart_prices")).toEqual([
      "41 nights to review",
      "€418 → €479 on average, next 30 open nights",
    ]);
    expect(line("behind_others")).toEqual([
      "8 of the next 30 nights booked; your other listings have 22",
    ]);
    expect(line("balance_due", 0)).toEqual(["Here since Sat 26 Dec"]);
    expect(line("balance_due", 1)).toEqual(["Arrives Sun 27 Dec"]);
    expect(line("reviews")).toEqual([
      "3 reviews waiting, the lowest 8 out of 10",
      "Answer by Wed 30 Dec",
    ]);
    expect(line("missing_channel")).toEqual([
      "Booking.com brings 50% of the bookings at 2 of your other listings",
    ]);
    const missing = card("missing_channel");
    expect(linkText(missing.lines[0]!, missing.kind, t)).toBe("Connect Booking.com");
  });

  it("writes a run of nights once, whichever month it ends in", () => {
    expect(nightRange("2026-12-27", "2026-12-28", "en")).toBe("27–28 Dec");
    expect(nightRange("2026-12-31", "2027-01-02", "en")).toBe("31 Dec – 2 Jan");
    expect(nightRange("2027-01-09", "2027-01-09", "en")).toBe("9 Jan");
    expect(nightRange("2027-02-01", "2027-02-03", "fr")).toBe("1–3 févr.");
  });

  it("has every sentence in every language, with nothing left unfilled", () => {
    for (const [locale, messages] of [
      ["en", en],
      ["fr", fr],
      ["ar", ar],
    ] as const) {
      const tr = say(messages as typeof en, locale);
      expect(cards).toHaveLength(9);
      for (const c of cards) {
        const all = [
          cardTitle(c, tr),
          cardWhy(c, tr),
          ...c.lines.flatMap((l) => lineText(l, c.kind, tr, locale, TODAY)),
          ...(c.fixable ? [] : c.lines.map((l) => linkText(l, c.kind, tr))),
        ];
        for (const text of all) expect(text).not.toMatch(/opportunities\.|[{}]|undefined|NaN/);
      }
    }
  });
});
