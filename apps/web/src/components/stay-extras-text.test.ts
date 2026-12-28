import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { StayOffer, WhyClosed } from "@pms/core";
import type { StayExtraRow } from "@pms/db";
import { createTranslator } from "next-intl";
import ar from "../messages/ar.json";
import en from "../messages/en.json";
import fr from "../messages/fr.json";
import {
  guestSees,
  guestWhy,
  optionValue,
  ordersOf,
  whyShort,
  whyText,
  wishFrom,
  wishText,
  type SayExtras,
} from "./stay-extras-text";

const LOCALES = ["en", "fr", "ar"] as const;
const say = (locale: (typeof LOCALES)[number]): SayExtras =>
  createTranslator({
    locale,
    messages: { en, fr, ar }[locale] as typeof en,
    namespace: "stayExtras",
    onError: (e) => {
      throw e;
    },
  }) as unknown as SayExtras;

const REASONS: WhyClosed[] = [
  { kind: "off" },
  { kind: "cancelled" },
  { kind: "over" },
  { kind: "agreed", at: "12:00" },
  { kind: "too_early", opens: "2026-10-07" },
  { kind: "guests_leave", at: "11:00", ready: "15:00" },
  { kind: "guests_arrive", at: "15:00", latest: "11:00" },
  { kind: "blocked" },
  { kind: "nights_taken" },
  { kind: "currency" },
  { kind: "no_price" },
  { kind: "no_hours" },
];

const order = (over: Partial<StayExtraRow>): StayExtraRow => ({
  id: "o",
  propertyId: "p",
  propertyTitle: "Lagos Villa",
  timezone: "Europe/Lisbon",
  bookingId: "b",
  guestName: "Marta Reis",
  channel: null,
  arrivalDate: "2026-10-10",
  departureDate: "2026-10-13",
  bookingStatus: "new",
  kind: "late_check_out",
  extraId: null,
  name: null,
  quantity: 1,
  day: "2026-10-13",
  time: "13:00",
  side: null,
  nightly: null,
  amountMinor: 2_000,
  vatMinor: 0,
  cityTaxMinor: 0,
  currency: "EUR",
  state: "requested",
  source: "guest",
  closesNight: false,
  blockId: null,
  folioLineId: null,
  requestedAt: "2026-10-12T08:00:00Z",
  decidedAt: null,
  decidedByName: null,
  ...over,
});

describe("what a guest wants, in words", () => {
  it("names the hour and the day, the nights or the thing", () => {
    const t = say("en");
    expect(wishText(order({}), t, "en")).toMatch(/^check-out by 13:00 on /);
    expect(
      wishText(order({ kind: "early_check_in", day: "2026-10-10", time: "12:00" }), t, "en"),
    ).toMatch(/^check-in from 12:00 on /);
    expect(wishText(order({ kind: "extra_night", quantity: 1 }), t, "en")).toBe("1 more night");
    expect(wishText(order({ kind: "extra_night", quantity: 3 }), t, "en")).toBe("3 more nights");
    expect(wishText(order({ kind: "extra", name: "Breakfast" }), t, "en")).toBe("Breakfast");
    expect(wishText(order({ kind: "extra", name: "Breakfast", quantity: 2 }), t, "en")).toBe(
      "Breakfast × 2",
    );
  });

  it.each(LOCALES)("every reason has words for the team in %s", (locale) => {
    const t = say(locale);
    for (const why of REASONS) {
      expect(whyText(why, t, locale)).not.toMatch(/stayExtras|\{|undefined/);
      expect(whyShort(why, t)).not.toMatch(/stayExtras|\{|undefined/);
    }
  });

  it("guests are told what is in the way, and nothing about settings", () => {
    const t = say("en");
    const told = REASONS.filter((why) => guestWhy(why, t, "en") !== null).map((why) => why.kind);
    expect(told).toEqual(["too_early", "guests_leave", "guests_arrive", "blocked", "nights_taken"]);
  });
});

describe("the choice of a form", () => {
  const time = fc
    .tuple(fc.integer({ min: 0, max: 23 }), fc.constantFrom(0, 30))
    .map(([h, m]) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`);

  it("comes back as the wish it was", () => {
    fc.assert(
      fc.property(
        time,
        fc.constantFrom("early_check_in" as const, "late_check_out" as const),
        (at, kind) => {
          expect(wishFrom(kind, optionValue({ time: at }))).toEqual({ kind, time: at });
        },
      ),
    );
    fc.assert(
      fc.property(
        fc.constantFrom("before" as const, "after" as const),
        fc.integer({ min: 1, max: 14 }),
        (side, nights) => {
          expect(wishFrom("extra_night", optionValue({ side, nights }))).toEqual({
            kind: "extra_night",
            side,
            nights,
          });
        },
      ),
    );
    expect(wishFrom("extra", "breakfast", 2)).toEqual({
      kind: "extra",
      extraId: "breakfast",
      quantity: 2,
    });
  });

  it("is nothing when somebody made it up", () => {
    const made: [string, string][] = [
      ["extra", ""],
      ["extra_night", "after"],
      ["extra_night", "after:0"],
      ["extra_night", "after:-1"],
      ["extra_night", "after:1.5"],
      ["extra_night", "sideways:1"],
      ["late_check_out", "1pm"],
      ["late_check_out", ""],
      ["upgrade", "12:00"],
    ];
    for (const [kind, pick] of made) expect(wishFrom(kind, pick)).toBeNull();
  });
});

describe("the orders that still say something", () => {
  it("puts the agreed one and the open one apart, and forgets an older no", () => {
    const no = order({ id: "no", state: "declined", requestedAt: "2026-10-11T08:00:00Z" });
    const yes = order({ id: "yes", state: "confirmed", requestedAt: "2026-10-11T09:00:00Z" });
    const open = order({ id: "open", requestedAt: "2026-10-11T10:00:00Z" });
    const early = order({ id: "early", kind: "early_check_in", day: "2026-10-10" });
    expect(ordersOf("late_check_out", [no])).toMatchObject({ declined: { id: "no" } });
    expect(ordersOf("late_check_out", [open, no, early, yes])).toEqual({
      agreed: yes,
      waiting: open,
      declined: null,
    });
  });

  it("a time for a day the stay no longer ends on is history", () => {
    const old = order({ state: "confirmed", departureDate: "2026-10-14" });
    expect(ordersOf("late_check_out", [old]).agreed).toBeNull();
    const nights = order({ kind: "extra_night", state: "confirmed", departureDate: "2026-10-14" });
    expect(ordersOf("extra_night", [nights]).agreed).toBe(nights);
  });

  it("the guest page leaves out what it cannot explain", () => {
    const t = say("en");
    const closed = (why: WhyClosed): StayOffer => ({
      kind: "late_check_out",
      state: "closed",
      why,
    });
    const sees = (why: WhyClosed, orders: StayExtraRow[] = []) =>
      guestSees(closed(why), orders, t, "en");
    expect(sees({ kind: "off" })).toBe(false);
    expect(sees({ kind: "off" }, [order({})])).toBe(true);
    expect(sees({ kind: "nights_taken" })).toBe(true);
    const agreed = order({ state: "confirmed" });
    expect(sees({ kind: "agreed", at: "13:00" }, [agreed])).toBe(true);
    expect(sees({ kind: "over" }, [agreed])).toBe(false);
  });
});
