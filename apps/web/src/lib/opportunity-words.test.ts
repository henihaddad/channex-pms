import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import { isNightKind, OPPORTUNITY_KINDS, type OpportunityFacts } from "@pms/core";
import ar from "@/messages/ar.json";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";
import type { PressView, Spotted, Taken } from "@/server/opportunities";
import {
  connectAt,
  didWords,
  lineWords,
  lookAt,
  pressedFor,
  soldWords,
  takenWords,
  worth,
  type Say,
} from "./opportunity-words";

const LOCALES = ["en", "fr", "ar"] as const;
type Locale = (typeof LOCALES)[number];
const say = (locale: Locale): Say =>
  createTranslator({
    locale,
    messages: { en, fr, ar }[locale],
    namespace: "opportunities",
    onError: (e) => {
      throw e;
    },
  }) as unknown as Say;

const PLACE = "01a2c000-0000-7000-8000-000000000001";
const STAY = "01a2c000-0000-7000-8000-000000000002";
const FACTS: { [K in OpportunityFacts["kind"]]: OpportunityFacts & { kind: K } } = {
  gap: { kind: "gap", length: 1, minStay: 2 },
  late_stay: { kind: "late_stay", usual: 2, minStay: 4 },
  closed: { kind: "closed" },
  extend: { kind: "extend", bookingId: STAY, arrival: "2027-01-01", departure: "2027-01-05" },
  channel_missing: { kind: "channel_missing", channel: "booking_com", earners: 9 },
};
const spotted = (kind: OpportunityFacts["kind"], more: Partial<Spotted> = {}): Spotted => ({
  seen: "x@1",
  key: "x",
  kind,
  propertyId: PLACE,
  place: "Ericeira Surf House",
  room: null,
  currency: "EUR",
  nights: ["2027-03-19"],
  amountMinor: 189_600,
  facts: FACTS[kind],
  guest: kind === "extend" ? { first: "Carmen", short: "Carmen V.", ask: null } : null,
  ...more,
});
const line = (o: Spotted, locale: Locale = "en") => lineWords(o, say(locale), locale).join(" · ");

describe("opportunities in words (spec 11 §11.8)", () => {
  it("says what an amount is, and never adds two currencies", () => {
    const totals = [
      { currency: "EUR", amountMinor: 221_800 },
      { currency: "USD", amountMinor: 30_000 },
      { currency: "GBP", amountMinor: 0 },
    ];
    expect(worth("gap", totals, say("en"), "en")).toBe("up to €2,218 · $300");
    expect(worth("channel_missing", totals.slice(0, 1), say("en"), "en")).toBe(
      "about €2,218 a month",
    );
    expect(worth("extend", totals.slice(2), say("en"), "en")).toBeNull();
  });

  it("names the nights and what keeps them from being booked", () => {
    expect(line(spotted("gap"))).toBe("19 Mar · your minimum stay is 2 nights");
    expect(line(spotted("late_stay", { nights: ["2027-01-02", "2027-01-03"] }))).toBe(
      "2–3 Jan · late bookers stay 2 nights, you ask for 4",
    );
    // three runs of nights: two are named, the rest is counted
    const nights = ["2027-01-02", "2027-01-05", "2027-01-08", "2027-01-09"];
    expect(line(spotted("closed", { nights }))).toBe("2 Jan, 5 Jan and 2 more nights");
    expect(line(spotted("channel_missing", { nights: [] }))).toBe(
      "9 of your other places make about €1,896 a month each on Booking.com",
    );
  });

  it("speaks of a guest by name, and of “the guest” where no name is on file", () => {
    const nights = ["2027-01-05", "2027-01-06", "2027-01-07"];
    const nameless = { first: "", short: "", ask: null };
    expect(line(spotted("extend", { nights }))).toBe(
      "Carmen V. leaves on Tue 5 Jan, then 3 nights are free",
    );
    expect(line(spotted("extend", { nights, guest: nameless }))).toBe(
      "the guest leaves on Tue 5 Jan, then 3 nights are free",
    );
    expect(line(spotted("extend", { nights, guest: nameless }), "fr")).toBe(
      "le client part le mar. 5 janv., puis 3 nuits sont libres",
    );
  });

  it("puts on the button how short a stay may be then, or how many nights open", () => {
    expect(pressedFor(spotted("gap"))).toBe(1);
    expect(pressedFor(spotted("late_stay"))).toBe(2);
    expect(pressedFor(spotted("closed", { nights: ["2027-01-02", "2027-01-03"] }))).toBe(2);
  });

  it("says what a press did, and what it left alone", () => {
    const r: Taken = {
      press: "p",
      kind: "gap",
      done: 1,
      nights: 1,
      places: 1,
      changed: 0,
      undoIds: ["u"],
    };
    const said = (more: Partial<Taken>, locale: Locale = "en") =>
      takenWords({ ...r, ...more }, "Loft 12", say(locale), locale);
    expect(said({})).toBe("Loft 12: 1 night opened to shorter stays.");
    expect(said({ places: 9, nights: 19, done: 19, changed: 2 })).toBe(
      "9 places: 19 nights opened to shorter stays. 2 others had changed since and were left alone.",
    );
    expect(said({}, "fr")).toBe("Loft 12\u00a0: 1 nuit ouverte aux séjours plus courts.");
    // the number of a flat stays with its name on a page that is read from the right
    expect(said({ nights: 3 }, "ar")).toContain("\u2068Loft 12\u2069: ");
  });

  it("says what came of a press", () => {
    const p: PressView = {
      id: "p",
      kind: "gap",
      at: "2026-12-29T10:00:00Z",
      place: "Alfama Loft",
      places: 1,
      guest: null,
      nights: 4,
      soldNights: 0,
      sold: [],
      canUndo: true,
      waiting: null,
    };
    const sold = { ...p, soldNights: 2, sold: [{ currency: "EUR", amountMinor: 32_000 }] };
    expect(didWords(p, say("en"), "en")).toBe("Alfama Loft: 4 nights opened to shorter stays");
    expect(soldWords(p, say("en"), "en")).toBe("none sold yet");
    expect(soldWords(sold, say("en"), "en")).toBe("2 of 4 sold since, €320");
    const asked: PressView = { ...p, kind: "extend", guest: "Carmen V.", canUndo: false };
    expect(didWords(asked, say("en"), "en")).toBe(
      "Alfama Loft: Carmen V. was asked to stay longer",
    );
    expect(didWords({ ...asked, guest: "" }, say("en"), "en")).toBe(
      "Alfama Loft: the guest was asked to stay longer",
    );
    const waiting = { threadId: "t", propertyId: PLACE, messageId: "m" };
    expect(soldWords({ ...asked, waiting }, say("en"), "en")).toBe("not sent yet");
  });

  it("leads to the nights, the stay or the place", () => {
    expect(lookAt(spotted("gap"))).toBe(`/calendar?propertyId=${PLACE}&from=2027-03-19`);
    expect(lookAt(spotted("extend"))).toBe(`/reservations/${STAY}`);
    expect(lookAt(spotted("channel_missing", { nights: [] }))).toBe(`/properties/${PLACE}`);
    expect(connectAt(PLACE, "booking_com")).toBe(
      `/channels/new?propertyId=${PLACE}&channel=booking_com`,
    );
  });

  it("has every word for every kind in every language", () => {
    for (const locale of LOCALES) {
      const t = say(locale);
      for (const kind of OPPORTUNITY_KINDS) {
        if (isNightKind(kind))
          for (const n of [1, 2, 3, 11, 100])
            for (const key of ["act", "did"]) expect(t(`kind.${kind}.${key}`, { n })).not.toBe("");
        for (const key of ["title", "why"]) expect(t(`kind.${kind}.${key}`)).not.toBe("");
        expect(line(spotted(kind), locale)).not.toBe("");
      }
    }
  });
});
