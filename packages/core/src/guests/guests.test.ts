import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LocalDate } from "../shared/local-date.js";
import { barredBy, blockThere, turnedAway, waysToBlock } from "./barred.js";
import { guestFigures, type GuestStay } from "./figures.js";
import {
  canForget,
  forgetOn,
  forgottenUntil,
  isKeepMonths,
  KEEP_MONTHS,
  neededFor,
  type StayToForget,
} from "./forget.js";
import { guestKeys } from "./keys.js";

const TODAY = "2026-12-28";
const stay = (arrivalDate: string, departureDate: string, over: Partial<GuestStay> = {}) => ({
  ...{ status: "new", nobodyCame: false, currency: "EUR", totalMinor: 10_000 },
  ...{ otaName: "Booking.com", bookedOn: `${arrivalDate}T08:00:00Z` },
  arrivalDate,
  departureDate,
  ...over,
});

describe("the figures of a guest", () => {
  it("counts what was, is and will be, and sets aside what never happened", () => {
    const f = guestFigures(
      [
        stay("2027-02-01", "2027-02-04", { otaName: "Direct", bookedOn: "2026-12-01T09:00:00Z" }),
        stay("2026-05-01", "2026-05-05", { otaName: "AirBNB", totalMinor: 40_000 }),
        stay("2026-12-26", "2026-12-30", { currency: "USD", totalMinor: 90_000 }),
        stay("2026-08-01", "2026-08-09", { status: "cancelled", otaName: "Expedia" }),
        stay("2026-09-01", "2026-09-03", { nobodyCame: true }),
      ],
      TODAY,
    );
    expect(f).toEqual({
      ...{ stays: 3, toCome: 1, nights: 11, cancelled: 1, noShows: 1 },
      value: [
        { currency: "USD", amountMinor: 90_000 },
        { currency: "EUR", amountMinor: 50_000 },
      ],
      channels: ["airbnb", "expedia", "booking_com", "direct"],
      ...{ first: "2026-05-01", last: "2026-12-26", next: "2027-02-01", over: "2027-02-04" },
      ...{ left: "2026-05-05", here: true, directAfterChannel: true },
    });
  });

  it("a direct booking made before the first stay through a channel was over is no change of mind", () => {
    const both = (bookedOn: string) =>
      guestFigures(
        [
          stay("2026-05-01", "2026-05-05", { otaName: "Expedia" }),
          stay("2026-07-01", "2026-07-03", { otaName: "Staff", bookedOn }),
        ],
        TODAY,
      ).directAfterChannel;
    expect(both("2026-05-04T23:00:00Z")).toBe(false);
    expect(both("2026-05-05T07:00:00Z")).toBe(true);
  });

  it("nobody gets lost: every booking is a stay, cancelled or a no-show", () => {
    const day = (n: number) => LocalDate.parse("2026-01-01").plusDays(n).toString();
    const any = fc
      .record({
        from: fc.nat(700),
        nights: fc.integer({ min: 1, max: 20 }),
        status: fc.constantFrom("new", "modified", "cancelled"),
        nobodyCame: fc.boolean(),
        otaName: fc.constantFrom("Booking.com", "AirBNB", "Direct", null),
        currency: fc.constantFrom("EUR", "TND"),
        totalMinor: fc.nat(1_000_000),
      })
      .map(({ from, nights, ...over }) => stay(day(from), day(from + nights), over));
    fc.assert(
      fc.property(fc.array(any, { maxLength: 12 }), (all) => {
        const f = guestFigures(all, TODAY);
        expect(f.stays + f.cancelled + f.noShows).toBe(all.length);
        expect(f.value.reduce((a, v) => a + v.amountMinor, 0)).toBe(
          all
            .filter((s) => s.status !== "cancelled" && !s.nobodyCame)
            .reduce((a, s) => a + s.totalMinor, 0),
        );
        expect(f.last === null || f.last <= TODAY).toBe(true);
        expect(f.left === null || f.left <= TODAY).toBe(true);
        // whoever came is here still, or left one day
        expect(f.last === null).toBe(f.left === null && !f.here);
        expect(f.next === null || f.next > TODAY).toBe(true);
        expect((f.next === null) === (f.toCome === 0)).toBe(true);
      }),
    );
  });
});

describe("forgetting a guest", () => {
  it("counts the months from the last day, in the calendar", () => {
    expect(forgetOn("2026-08-31", 25)).toBe("2028-09-30");
    expect(forgetOn("2024-02-29", 13)).toBe("2025-03-29");
    for (const n of KEEP_MONTHS) expect(isKeepMonths(n)).toBe(true);
    for (const n of [0, 12, "25", null, undefined, -25]) expect(isKeepMonths(n)).toBe(false);
  });

  it("the night job and the guest's page mean the same day", () => {
    const days = fc.nat(3_000).map((n) => LocalDate.parse("2020-01-01").plusDays(n));
    fc.assert(
      fc.property(days, fc.constantFrom(...KEEP_MONTHS), (today, months) => {
        const last = LocalDate.parse(forgottenUntil(today.toString(), months));
        expect(forgetOn(last.toString(), months) <= today.toString()).toBe(true);
        expect(forgetOn(last.plusDays(1).toString(), months) > today.toString()).toBe(true);
      }),
    );
  });

  const over = (more: Partial<StayToForget> = {}): StayToForget => ({
    ...{ status: "new", nobodyCame: false, departureDate: "2026-06-01" },
    ...{ balanceMinor: 0, depositHeld: false, moneyToCome: false },
    ...more,
  });

  it("waits for a stay that is not over, and for money of theirs that is not back", () => {
    expect(neededFor([over()], TODAY)).toEqual([]);
    expect(neededFor([over(), over({ departureDate: TODAY })], TODAY)).toEqual(["to_come"]);
    expect(neededFor([over({ departureDate: "2027-01-02", status: "cancelled" })], TODAY)).toEqual(
      [],
    );
    expect(neededFor([over({ departureDate: "2027-01-02", nobodyCame: true })], TODAY)).toEqual([]);
    expect(neededFor([over({ depositHeld: true })], TODAY)).toEqual(["deposit"]);
    expect(neededFor([over({ moneyToCome: true })], TODAY)).toEqual(["owed"]);
    for (const why of ["to_come", "deposit", "owed"] as const)
      expect([why, canForget([why]), canForget(["owes", why])]).toEqual([why, false, false]);
  });

  it("an open bill is said and stops nobody: cash may never have been written down", () => {
    const needed = neededFor([over({ balanceMinor: 500 }), over()], TODAY);
    expect(needed).toEqual(["owes"]);
    expect(canForget(needed)).toBe(true);
    expect(canForget([])).toBe(true);
  });
});

describe("a guest the host does not want back", () => {
  const max = {
    ...{ id: "max", name: "Max", surname: "Bad", email: "max@example.com" },
    ...{ phone: "+49 170 5551234", country: "DE" },
  };
  const eva = { id: "eva", name: "Eva", surname: "Worse", email: "eva@example.com" };

  it("is found by what is hardest to change, and a namesake is only a question", () => {
    const by = (name: string, surname: string, more: object = {}) => {
      const f = barredBy({ name, surname, ...more }, [eva, max]);
      return f && [f.guest.id, f.by];
    };
    expect(by("Max", "Bad", { email: "max@example.com" })).toEqual(["max", "guest"]);
    expect(by("Anna", "Good", { phone: "0170 5551234" })).toEqual(["max", "phone"]);
    expect(by("Max", "Bad", { email: "new@example.com" })).toEqual(["max", "name"]);
    expect(by("Max", "Bad", { country: "AT" })).toBeNull();
    // the stronger sign wins, whoever comes first in the list
    expect(by("Eva", "Worse", { email: "max@example.com" })).toEqual(["max", "email"]);
    expect(by("Anna", "Good")).toBeNull();
    expect(
      ["guest", "email", "phone", "name", undefined].map((x) => turnedAway(x as "name")),
    ).toEqual([true, true, true, false, false]);
  });

  it("can be kept away on the channel as well, while the channel allows it", () => {
    const on = (otaName: string, today: string, more: object = {}) =>
      blockThere({ ...stay("2026-12-20", "2026-12-24", { otaName }), ...more }, today);
    const booking = { channel: "booking_com", from: "2026-12-20", until: "2026-12-31" };
    expect(on("Booking.com", "2026-12-19")).toEqual({ ...booking, open: false });
    expect(on("Booking.com", "2026-12-20")).toEqual({ ...booking, open: true });
    expect(on("Booking.com", "2026-12-31")).toEqual({ ...booking, open: true });
    expect(on("Booking.com", "2027-01-01")).toEqual({ ...booking, open: false });
    expect(on("Booking.com", TODAY, { status: "cancelled" })).toBeNull();
    expect(on("Booking.com", TODAY, { nobodyCame: true })).toBeNull();
    expect(on("AirBNB", "2030-01-01")).toEqual({ channel: "airbnb" });
    expect(on("Expedia", TODAY)).toBeNull();
    expect(on("Direct", TODAY)).toBeNull();
  });

  it("is told once for each channel, by the stay that lets it happen", () => {
    const old = stay("2025-03-01", "2025-03-04");
    const last = stay("2026-06-01", "2026-06-04");
    const now = stay("2026-12-26", "2026-12-29");
    const next = stay("2027-02-01", "2027-02-04");
    const later = stay("2027-05-01", "2027-05-04");
    const airbnb = stay("2024-01-01", "2024-01-03", { otaName: "Airbnb" });
    const way = (...stays: GuestStay[]) =>
      waysToBlock(stays, TODAY).map((w) => [w.channel, w.stay.arrivalDate]);
    expect(way(old, next, airbnb, now, last, stay("2026-12-20", "2026-12-21"))).toEqual([
      ["airbnb", "2024-01-01"],
      ["booking_com", "2026-12-20"],
    ]);
    expect(way(old, later, next, last)).toEqual([["booking_com", "2027-02-01"]]);
    expect(way(old, last)).toEqual([["booking_com", "2026-06-01"]]);
    expect(way(stay("2026-12-01", "2026-12-03", { otaName: "Direct" }))).toEqual([]);
  });
});

describe("what a guest is found by", () => {
  const marks = { fingerprint: (text: string) => `<${text}>` };
  const keys = (name: string, surname: string, more: object = {}, org = "org-1") =>
    guestKeys(marks, org, { name, surname, ...more });

  it("is the same however the guest typed it, and another one in another organization", () => {
    const one = keys("Jürgen", "Müller", { email: "J.Mueller+x@Gmail.com", phone: "0170 5551234" });
    expect(one).toEqual({
      email: "<org-1:guest.email:jmueller@gmail.com>",
      phone: "<org-1:guest.phone:05551234>",
      name: "<org-1:guest.name:jurgen muller>",
    });
    expect(
      keys("JUERGEN", "Mueller", { email: "jmueller@googlemail.com", phone: "+49 170 5551234" }),
    ).toEqual(one);
    expect(keys("Jürgen", "Müller", {}, "org-2").name).not.toBe(one.name);
  });

  it("is nothing where nothing was said", () => {
    expect(keys("", "Smith")).toEqual({ email: null, phone: null, name: null });
    expect(keys("Ann", "Smith", { email: "-", phone: "000000" })).toMatchObject({
      email: null,
      phone: null,
    });
  });
});
