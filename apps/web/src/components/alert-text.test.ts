import {
  cancellationSpike,
  lowOccupancy,
  reviewScoreDrop,
  slaBreaches,
  statementMismatch,
  syncDegraded,
  unackedBookings,
  zeroBookingChannel,
  type AlertCandidate,
} from "@pms/core";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import ar from "../messages/ar.json";
import en from "../messages/en.json";
import fr from "../messages/fr.json";
import { alertText } from "./alert-text";

const say = (locale: string, messages: typeof en) =>
  createTranslator({
    locale,
    messages: messages as Record<string, unknown>,
    namespace: "alertWords",
    onError: (e) => {
      throw e;
    },
  }) as unknown as Parameters<typeof alertText>[1];

const home = { propertyId: "p", propertyTitle: "Alfama Terrace" };
const night = (date: string, daysOut = 2) => ({ date, occupancyBps: 0, daysOut, left: 4 });
const now = "2026-12-28T09:00:00Z";
const link = "/x";

/** What the rules really raise, and the three that the jobs word themselves. */
const raised: AlertCandidate[] = [
  lowOccupancy({ ...home, rooms: 4, nights: [night("2026-12-30"), night("2027-01-02")] }),
  lowOccupancy({ ...home, rooms: 4, nights: [night("2026-12-30")] }),
  lowOccupancy({
    ...home,
    rooms: 1,
    nights: [night("2026-12-30"), night("2026-12-31"), night("2027-01-02")],
  }),
  zeroBookingChannel({
    ...home,
    connectionId: "c",
    channel: "BookingCom",
    lastBookingAt: "2026-12-01T09:00:00Z",
    activeSince: "2026-01-01T09:00:00Z",
    bookings: 90,
    usualDays: 3.9,
    now,
  }),
  cancellationSpike({
    ...home,
    channel: "Airbnb",
    recentRateBps: 4000,
    baselineRateBps: 1000,
    recentBookings: 9,
    recentCancelled: 4,
  }),
  syncDegraded({ ...home, failed: 3, conflicted: 1, waiting: 12 }),
  unackedBookings({ orgId: "o", count: 2, oldestMinutes: 21 }),
  slaBreaches({ orgId: "o", breaching: 3 }),
  reviewScoreDrop({
    ...home,
    recentAvg: 7.4,
    baselineAvg: 9.1,
    recentReviews: 3,
    baselineReviews: 40,
  }),
  statementMismatch({
    ...home,
    statementId: "s",
    period: "2026-11",
    statementMinor: 120_050,
    reportMinor: 118_000,
    follows: false,
    currency: "EUR",
  }),
  statementMismatch({
    ...home,
    statementId: "s",
    period: "2026-11",
    statementMinor: 120_050,
    reportMinor: 118_000,
    follows: true,
    currency: "EUR",
  }),
].flatMap((a) => (a ? [a] : []));
const worded: AlertCandidate[] = (
  [
    ["double_booking", { home: "Alfama Terrace", count: 2, from: "2027-01-04", to: "2027-01-06" }],
    ["calendar_unreadable", { site: "Vrbo", home: "Alfama Terrace" }],
    [
      "rate_import_pending",
      { provider: "PriceLabs", changes: 12, fetched: 90, refused: 1, held: 2 },
    ],
  ] as const
).map(([type, facts]) => ({
  type,
  facts,
  propertyId: "p",
  key: "k",
  severity: "warning" as const,
  title: "T",
  detail: "D",
  link,
}));

describe("an alert in the reader's language", () => {
  it("has words for every kind, in every language, with nothing left open", () => {
    expect(raised).toHaveLength(11);
    for (const [locale, messages] of [
      ["en", en],
      ["fr", fr as typeof en],
      ["ar", ar as typeof en],
    ] as const)
      for (const a of [...raised, ...worded]) {
        const { title, detail } = alertText(a, say(locale, messages), locale);
        for (const text of [title, detail]) {
          expect(text, `${locale} ${a.type}`).not.toMatch(/[{}]|undefined|NaN|alertWords/);
          expect(text.length).toBeGreaterThan(10);
        }
        if (locale !== "en") expect(title).not.toBe(a.title);
      }
  });

  it("writes amounts, shares and days the way the reader does", () => {
    const say3 = (a: AlertCandidate) => alertText(a, say("fr", fr as typeof en), "fr");
    expect(say3(raised[0]!).detail).toBe(
      "Moins de 40 % : 30 décembre et 2 janvier. Un prix plus bas ou un séjour minimum plus court peut les remplir.",
    );
    expect(say3(raised[8]!).title).toContain("7,4");
    expect(say3(raised[9]!).title).toContain("novembre 2026");
    expect(alertText(raised[1]!, say("en", en), "en").title).toBe(
      "Alfama Terrace: 30 Dec is under 40% sold",
    );
    // one room is never "under 40 %": it is free, or it is not
    expect(alertText(raised[2]!, say("en", en), "en")).toEqual({
      title: "Alfama Terrace: 3 of the next 7 nights are still free",
      detail:
        "Free on 30 December, 31 December, and 2 January. A lower price or a shorter minimum stay may fill them.",
    });
    expect(alertText(raised[3]!, say("en", en), "en")).toEqual({
      title: "Alfama Terrace: no Booking.com booking for 27 days",
      detail:
        "It used to bring one every 4 days and has gone quiet. Often the listing has lost its connection, or cannot be found there.",
    });
    expect(say3(raised[3]!).detail).toContain("tous les 4 jours");
    // one kept from before the usual wait was counted
    const facts = Object.fromEntries(
      Object.entries(raised[3]!.facts).filter(([key]) => key !== "usual"),
    );
    expect(alertText({ ...raised[3]!, facts }, say("en", en), "en").detail).toContain(
      "It used to bring bookings and has gone quiet.",
    );
    expect(alertText(raised[10]!, say("en", en), "en")).toEqual({
      title: "Alfama Terrace, November 2026: a stay has changed since the owner statement went out",
      detail:
        "Statement: €1,200.50. The same nights are worth €1,180 now. The next statement to the owner carries the difference.",
    });
  });

  it("falls back to what was stored: an old alert, or a kind it does not know", () => {
    const stored = { title: "T", detail: "D" };
    const old = { ...stored, type: "low_occupancy", facts: null };
    const unknown = { ...stored, type: "made_up", facts: { home: "x" } };
    expect(alertText(old, say("fr", fr as typeof en), "fr")).toEqual(stored);
    expect(alertText(unknown, say("fr", fr as typeof en), "fr")).toEqual(stored);
  });
});
