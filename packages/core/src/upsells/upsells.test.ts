import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LocalDate } from "../shared/local-date.js";
import {
  agreedTimes,
  canMoveExtra,
  chosenOption,
  DEFAULT_STAY_OFFERS,
  LEAD_MINUTES,
  minutesOf,
  groupStays,
  offersFor,
  offersLookBack,
  offersPreview,
  outOfTotal,
  parseStayOffers,
  stayOfferProblems,
  withTaxes,
  type OfferStay,
  type StayOffer,
  type StayOfferKind,
  type StayOfferSettings,
  type StaySide,
} from "./index.js";
import { byCharacter } from "../shared/text.js";

const empty: StaySide = { guests: null, blocked: false, forSale: false, nights: [] };
const stay: OfferStay = {
  status: "new",
  arrivalDate: "2027-03-10",
  departureDate: "2027-03-13",
  checkInTime: "15:00",
  checkOutTime: "11:00",
  currency: "EUR",
  sellsIn: "EUR",
  nightMinor: 14_200,
  checkedIn: false,
  left: false,
  channel: null,
  taxes: null,
  before: empty,
  after: empty,
};
const on: StayOfferSettings = {
  ...DEFAULT_STAY_OFFERS,
  early: { ...DEFAULT_STAY_OFFERS.early, mode: "instant" },
  late: { ...DEFAULT_STAY_OFFERS.late, mode: "instant" },
  night: { ...DEFAULT_STAY_OFFERS.night, mode: "instant" },
};
const morning = { today: "2027-03-09", now: "09:00" };
const leaving = { today: "2027-03-12", now: "09:00" };
const of = (kind: StayOfferKind, offers: StayOffer[]): StayOffer =>
  offers.find((o) => o.kind === kind)!;
const times = (o: StayOffer): string[] =>
  o.state === "open" && o.kind !== "extra_night" ? o.options.map((x) => x.time) : [];

describe("taxes on what is bought later", () => {
  const rules = { vatBps: 1_000, cityTaxPerPersonNightMinor: 200, cityTaxMaxNights: 4 };
  const taxed: OfferStay = { ...stay, taxes: { rules, adults: 2 } };

  it("shows the price with the taxes the booking page adds, and keeps them apart", () => {
    const o = of("early_check_in", offersFor(taxed, on, morning));
    if (o.state !== "open" || o.kind === "extra_night") throw new Error("open");
    expect(o.options[0]).toEqual({
      time: "14:00",
      // €14 and 10 % on it is €15.40: the guest reads a round price, the taxes are inside
      minor: 1_500,
      vatMinor: 136,
      cityTaxMinor: 0,
      closesNight: false,
    });
  });

  it("counts city tax for the added nights, up to the nights the city taxes", () => {
    const nights = ["2027-03-13", "2027-03-14"].map((date) => ({
      date,
      minor: 10_000,
      edge: true,
    }));
    const o = of(
      "extra_night",
      offersFor({ ...taxed, after: { ...empty, forSale: true, nights } }, on, leaving),
    );
    if (o.state !== "open" || o.kind !== "extra_night") throw new Error("open");
    // three nights so far: the fourth is taxed (2 adults × €2), the fifth is not
    expect(o.options.map((x) => [x.nights, x.minor, x.vatMinor, x.cityTaxMinor])).toEqual([
      [1, 8_500 + 850 + 400, 850, 400],
      [2, 17_000 + 1_700 + 400, 1_700, 400],
    ]);
    expect(o.options[1]?.fullMinor).toBe(20_000 + 2_000 + 400);
    // the booking keeps the price of the night, the taxes go on the bill
    expect(o.options[1]?.nightly).toEqual({ "2027-03-13": 8_500, "2027-03-14": 8_500 });
  });

  it("finds the taxes inside a sum the host named, and never more than the sum", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: 0, max: 3_000 }),
        fc.integer({ min: 0, max: 1_000 }),
        fc.option(fc.integer({ min: 0, max: 10 })),
        fc.integer({ min: 1, max: 8 }),
        fc.record({ nights: fc.nat({ max: 12 }), added: fc.nat({ max: 5 }) }),
        (net, vatBps, city, cap, adults, length) => {
          const t = {
            rules: { vatBps, cityTaxPerPersonNightMinor: city, cityTaxMaxNights: cap },
            adults,
          };
          const price = withTaxes(net, t, length);
          expect(price.minor).toBe(net + price.vatMinor + price.cityTaxMinor);
          const back = outOfTotal(price.minor, t, length);
          expect(back.cityTaxMinor).toBe(price.cityTaxMinor);
          expect(Math.abs(back.vatMinor - price.vatMinor)).toBeLessThanOrEqual(1);
          const named = outOfTotal(net, t, length);
          expect(named.vatMinor + named.cityTaxMinor).toBeLessThanOrEqual(net);
          expect(Math.min(named.vatMinor, named.cityTaxMinor)).toBeGreaterThanOrEqual(0);
        },
      ),
    );
    expect(outOfTotal(0, { rules, adults: 2 }, { nights: 2, added: 1 })).toEqual({
      minor: 0,
      vatMinor: 0,
      cityTaxMinor: 0,
    });
  });
});

describe("early check-in", () => {
  it("sells each hour from the house check-in back to the host's limit", () => {
    const o = of("early_check_in", offersFor(stay, on, morning));
    expect(o).toMatchObject({ state: "open", ask: false, day: "2027-03-10", standard: "15:00" });
    if (o.state !== "open" || o.kind === "extra_night") throw new Error("open");
    // a tenth of €142 for each hour, in whole euros
    expect(o.options.map((x) => [x.time, x.minor])).toEqual([
      ["14:00", 1_400],
      ["13:00", 2_800],
      ["12:00", 4_300],
      ["11:00", 5_700],
    ]);
  });

  it("starts after the other guests left and the home is clean, and says so when nothing is left", () => {
    const before = { ...empty, guests: "11:00" };
    expect(times(of("early_check_in", offersFor({ ...stay, before }, on, morning)))).toEqual([
      "14:00",
      "13:00",
    ]);
    // the other guests bought a late check-out
    const late = { ...empty, guests: "14:00" };
    expect(of("early_check_in", offersFor({ ...stay, before: late }, on, morning))).toEqual({
      kind: "early_check_in",
      state: "closed",
      why: { kind: "guests_leave", at: "14:00", ready: "16:00" },
    });
  });

  it("takes the night before off sale only for the hours a new guest would be in the way", () => {
    const o = of(
      "early_check_in",
      offersFor({ ...stay, before: { ...empty, forSale: true } }, on, morning),
    );
    if (o.state !== "open" || o.kind === "extra_night") throw new Error("open");
    expect(o.options.map((x) => [x.time, x.closesNight])).toEqual([
      ["14:00", false],
      ["13:00", false],
      ["12:00", true],
      ["11:00", true],
    ]);
  });

  it("is not offered too early, after arrival, when the owner is there, or on a cancelled stay", () => {
    const why = (s: OfferStay, m = morning) => {
      const o = of("early_check_in", offersFor(s, on, m));
      return o.state === "closed" ? o.why : null;
    };
    expect(why(stay, { today: "2027-03-01", now: "09:00" })).toEqual({
      kind: "too_early",
      opens: "2027-03-07",
    });
    expect(why({ ...stay, checkedIn: true })).toEqual({ kind: "over" });
    expect(why({ ...stay, status: "cancelled" })).toEqual({ kind: "cancelled" });
    expect(why({ ...stay, before: { ...empty, blocked: true } })).toEqual({ kind: "blocked" });
    // the same day at 13:30: 14:00 is too close, and there is nothing after it
    expect(why(stay, { today: "2027-03-10", now: "13:30" })).toEqual({ kind: "over" });
  });

  it("never reads a price it cannot work out as free", () => {
    const dollars: StayOfferSettings = {
      ...on,
      early: { ...on.early, price: { kind: "amount", minor: 1_500, currency: "USD" } },
    };
    expect(of("early_check_in", offersFor(stay, dollars, morning))).toMatchObject({
      why: { kind: "currency" },
    });
    expect(of("early_check_in", offersFor({ ...stay, nightMinor: 0 }, on, morning))).toMatchObject({
      why: { kind: "no_price" },
    });
    const free: StayOfferSettings = {
      ...on,
      early: { ...on.early, price: { kind: "share", bps: 0 } },
    };
    const o = of("early_check_in", offersFor({ ...stay, nightMinor: 0 }, free, morning));
    expect(o).toMatchObject({ state: "open" });
  });
});

describe("late check-out", () => {
  it("ends in time for the clean before the next guests", () => {
    expect(times(of("late_check_out", offersFor(stay, on, leaving)))).toEqual([
      "12:00",
      "13:00",
      "14:00",
      "15:00",
    ]);
    const after = { ...empty, guests: "15:00" };
    expect(times(of("late_check_out", offersFor({ ...stay, after }, on, leaving)))).toEqual([
      "12:00",
      "13:00",
    ]);
    // they come early, and paid for it
    const early = { ...empty, guests: "13:00" };
    expect(of("late_check_out", offersFor({ ...stay, after: early }, on, leaving))).toMatchObject({
      why: { kind: "guests_arrive", at: "13:00", latest: "11:00" },
    });
  });

  it("is over once the guests left or the check-out time has come", () => {
    expect(of("late_check_out", offersFor({ ...stay, left: true }, on, leaving))).toMatchObject({
      why: { kind: "over" },
    });
    expect(
      of("late_check_out", offersFor(stay, on, { today: "2027-03-13", now: "11:00" })),
    ).toMatchObject({ why: { kind: "over" } });
  });
});

describe("extra nights", () => {
  const nights = [
    { date: "2027-03-13", minor: 12_000, edge: true },
    { date: "2027-03-14", minor: 13_050, edge: true },
    { date: "2027-03-15", minor: 9_000, edge: true },
    { date: "2027-03-16", minor: 9_000, edge: true },
  ];

  it("adds the free nights after the stay, one more each time, with the discount", () => {
    const o = of("extra_night", offersFor({ ...stay, after: { ...empty, nights } }, on, leaving));
    if (o.state !== "open" || o.kind !== "extra_night") throw new Error("open");
    expect(o.options.map((x) => [x.nights, x.departureDate, x.minor, x.fullMinor])).toEqual([
      [1, "2027-03-14", 10_200, 12_000],
      [2, "2027-03-15", 21_300, 25_050],
      [3, "2027-03-16", 28_900, 34_050],
    ]);
    expect(o.options[1]!.nightly).toEqual({ "2027-03-13": 10_200, "2027-03-14": 11_100 });
  });

  it("does not end on a day the host closed to departures, but can go past it", () => {
    const o = of(
      "extra_night",
      offersFor(
        {
          ...stay,
          after: { ...empty, nights: [{ ...nights[0]!, edge: false }, nights[1]!] },
        },
        on,
        leaving,
      ),
    );
    if (o.state !== "open" || o.kind !== "extra_night") throw new Error("open");
    expect(o.options.map((x) => x.nights)).toEqual([2]);
  });

  it("goes back before the arrival too, but never into the past", () => {
    const before = {
      ...empty,
      nights: [
        { date: "2027-03-09", minor: 10_000, edge: true },
        { date: "2027-03-08", minor: 10_000, edge: true },
      ],
    };
    const o = of("extra_night", offersFor({ ...stay, before }, on, morning));
    if (o.state !== "open" || o.kind !== "extra_night") throw new Error("open");
    expect(o.options.map((x) => [x.side, x.arrivalDate])).toEqual([["before", "2027-03-09"]]);
  });

  it("only asks when the booking was made on a channel, which changes the dates itself", () => {
    const o = of(
      "extra_night",
      offersFor({ ...stay, channel: "Airbnb", after: { ...empty, nights } }, on, leaving),
    );
    expect(o).toMatchObject({ state: "open", ask: true, channel: "Airbnb" });
  });
});

describe("what never happens, whatever the stay", () => {
  const time = fc
    .integer({ min: 0, max: 47 })
    .map((h) => `${String(Math.floor(h / 2)).padStart(2, "0")}:${h % 2 ? "30" : "00"}`);
  const side = fc.record({
    guests: fc.option(time, { nil: null }),
    blocked: fc.boolean(),
    forSale: fc.boolean(),
    nights: fc
      .array(fc.record({ minor: fc.integer({ min: 0, max: 90_000 }), edge: fc.boolean() }), {
        maxLength: 6,
      })
      .map((xs) => xs.map((x) => ({ ...x, date: "" }))),
  });
  const arb = fc
    .record({
      nights: fc.integer({ min: 1, max: 9 }),
      checkInTime: fc.constantFrom("14:00", "15:00", "16:00"),
      checkOutTime: fc.constantFrom("10:00", "11:00", "12:00"),
      nightMinor: fc.integer({ min: 0, max: 90_000 }),
      currency: fc.constantFrom("EUR", "TND", "JPY"),
      channel: fc.constantFrom(null, "Airbnb"),
      before: side,
      after: side,
      offset: fc.integer({ min: -12, max: 12 }),
      now: time,
      earlyLimit: time,
      lateLimit: time,
      bps: fc.integer({ min: 0, max: 5_000 }),
      cleanMinutes: fc.constantFrom(0, 60, 90, 120, 240),
    })
    .map((r) => {
      const arrival = LocalDate.parse("2027-03-10");
      const departure = arrival.plusDays(r.nights);
      const s: OfferStay = {
        ...stay,
        departureDate: departure.toString(),
        checkInTime: r.checkInTime,
        checkOutTime: r.checkOutTime,
        nightMinor: r.nightMinor,
        currency: r.currency,
        channel: r.channel,
        before: {
          ...r.before,
          nights: r.before.nights.map((n, i) => ({
            ...n,
            date: arrival.minusDays(i + 1).toString(),
          })),
        },
        after: {
          ...r.after,
          nights: r.after.nights.map((n, i) => ({ ...n, date: departure.plusDays(i).toString() })),
        },
      };
      const settings: StayOfferSettings = {
        early: {
          mode: "instant",
          limit: r.earlyLimit,
          price: { kind: "share", bps: r.bps },
          opensDays: 5,
        },
        late: {
          mode: "instant",
          limit: r.lateLimit,
          price: { kind: "share", bps: r.bps },
          opensDays: 5,
        },
        night: { mode: "instant", discountBps: 1_500, maxNights: 3, opensDays: 5 },
        cleanMinutes: r.cleanMinutes,
      };
      return {
        s,
        settings,
        moment: { today: arrival.plusDays(r.offset).toString(), now: r.now },
        clean: r.cleanMinutes,
      };
    });
  const min = (t: string) => minutesOf(t)!;

  it("no guest is let in before the others left and the clean was done, nor stays into the next clean", () => {
    fc.assert(
      fc.property(arb, ({ s, settings, moment, clean }) => {
        for (const o of offersFor(s, settings, moment)) {
          if (o.state !== "open" || o.kind === "extra_night") continue;
          for (const x of o.options) {
            if (o.kind === "early_check_in") {
              expect(min(x.time)).toBeLessThan(min(s.checkInTime));
              expect(min(x.time)).toBeGreaterThanOrEqual(min(settings.early.limit));
              if (s.before.guests)
                expect(min(x.time)).toBeGreaterThanOrEqual(min(s.before.guests) + clean);
              if (moment.today === s.arrivalDate)
                expect(min(x.time)).toBeGreaterThanOrEqual(min(moment.now) + LEAD_MINUTES);
              // still for sale and not closed with it: whoever books that night is gone in time
              if (s.before.forSale && !x.closesNight)
                expect(min(x.time)).toBeGreaterThanOrEqual(min(s.checkOutTime) + clean);
              expect(s.before.blocked).toBe(false);
            } else {
              expect(min(x.time)).toBeGreaterThan(min(s.checkOutTime));
              expect(min(x.time)).toBeLessThanOrEqual(min(settings.late.limit));
              if (s.after.guests)
                expect(min(x.time) + clean).toBeLessThanOrEqual(min(s.after.guests));
              if (s.after.forSale && !x.closesNight)
                expect(min(x.time) + clean).toBeLessThanOrEqual(min(s.checkInTime));
              expect(s.after.blocked).toBe(false);
            }
            expect(Number.isSafeInteger(x.minor)).toBe(true);
            expect(x.minor).toBeLessThanOrEqual(s.nightMinor);
          }
          const prices = o.options.map((x) => x.minor);
          expect(prices).toEqual([...prices].sort((a, b) => a - b));
          if (settings.early.price.kind === "share" && settings.early.price.bps > 0)
            expect(Math.min(...prices)).toBeGreaterThan(0);
        }
      }),
      { numRuns: 400 },
    );
  });

  it("two stays that follow each other cannot both buy the same hours", () => {
    fc.assert(
      fc.property(arb, fc.nat(), ({ s, settings, clean }, pick) => {
        // the first leaves on the day the second arrives; the first picks a late check-out
        const first = offersFor({ ...s, after: { ...empty, guests: s.checkInTime } }, settings, {
          today: s.departureDate,
          now: "06:00",
        });
        const late = of("late_check_out", first);
        const options = late.state === "open" && late.kind !== "extra_night" ? late.options : [];
        const agreed = options.length ? options[pick % options.length]!.time : s.checkOutTime;
        const second = offersFor(
          { ...stay, checkInTime: s.checkInTime, before: { ...empty, guests: agreed } },
          settings,
          { today: stay.arrivalDate, now: "06:00" },
        );
        for (const t of times(of("early_check_in", second)))
          expect(min(t)).toBeGreaterThanOrEqual(min(agreed) + clean);
      }),
      { numRuns: 300 },
    );
  });

  it("extra nights join the stay without a gap, are never in the past, and add up", () => {
    fc.assert(
      fc.property(arb, ({ s, settings, moment }) => {
        const o = of("extra_night", offersFor(s, settings, moment));
        if (o.state !== "open" || o.kind !== "extra_night") return;
        for (const x of o.options) {
          const dates = Object.keys(x.nightly).sort(byCharacter);
          expect(dates.length).toBe(x.nights);
          expect(x.nights).toBeLessThanOrEqual(3);
          const from = x.side === "before" ? x.arrivalDate : s.departureDate;
          const to = x.side === "before" ? s.arrivalDate : x.departureDate;
          expect(dates[0]).toBe(from);
          expect(LocalDate.parse(from).daysUntil(LocalDate.parse(to))).toBe(x.nights);
          if (x.side === "before") expect(from >= moment.today).toBe(true);
          expect(Object.values(x.nightly).reduce((a, b) => a + b, 0)).toBe(x.minor);
          expect(x.minor).toBeGreaterThan(0);
          expect(x.minor).toBeLessThanOrEqual(x.fullMinor);
        }
      }),
      { numRuns: 400 },
    );
  });
});

describe("a choice, an order, and the times agreed", () => {
  it("finds only what is still on offer", () => {
    const offers = offersFor(stay, on, morning);
    expect(chosenOption(offers, { kind: "early_check_in", time: "13:00" })).toMatchObject({
      day: "2027-03-10",
      option: { time: "13:00", minor: 2_800 },
    });
    expect(chosenOption(offers, { kind: "early_check_in", time: "10:00" })).toBeNull();
    expect(chosenOption(offers, { kind: "extra_night", side: "after", nights: 1 })).toBeNull();
  });

  it("an answer is given once", () => {
    expect(canMoveExtra("requested", "confirmed")).toBe(true);
    expect(canMoveExtra("declined", "confirmed")).toBe(false);
    expect(canMoveExtra("confirmed", "declined")).toBe(false);
    expect(canMoveExtra("confirmed", "cancelled")).toBe(true);
  });

  it("an early check-in for a day the stay no longer begins on does not count", () => {
    const extras = [
      { kind: "early_check_in", state: "confirmed", day: "2027-03-10", time: "12:00" },
      { kind: "late_check_out", state: "requested", day: "2027-03-13", time: "14:00" },
    ];
    expect(agreedTimes(extras, stay)).toEqual({ checkIn: "12:00", checkOut: null });
    expect(agreedTimes(extras, { ...stay, arrivalDate: "2027-03-11" })).toEqual({
      checkIn: null,
      checkOut: null,
    });
  });
});

describe("settings", () => {
  it("start with everything off, and stored nonsense never switches anything on", () => {
    expect(offersFor(stay, DEFAULT_STAY_OFFERS, morning).every((o) => o.state === "closed")).toBe(
      true,
    );
    expect(parseStayOffers({ early: { mode: "yes", limit: "25:00" }, night: 4 })).toEqual(
      DEFAULT_STAY_OFFERS,
    );
    expect(parseStayOffers(JSON.parse(JSON.stringify(on)))).toEqual(on);
  });

  it("says what is wrong", () => {
    expect(stayOfferProblems(on, { checkInTime: "15:00", checkOutTime: "11:00" })).toEqual([]);
    expect(
      stayOfferProblems(
        { ...on, early: { ...on.early, limit: "15:00" }, late: { ...on.late, limit: "11:00" } },
        { checkInTime: "15:00", checkOutTime: "11:00" },
      ),
    ).toEqual(["early_limit", "late_limit"]);
    expect(
      stayOfferProblems({ ...on, night: { ...on.night, discountBps: 9_500, maxNights: 0 } }),
    ).toEqual(["discount", "nights"]);
  });
});

describe("the look back", () => {
  const free = { ...empty, nights: [{ date: "2027-03-13", minor: 9_000, edge: true }] };
  const past: OfferStay[] = [
    stay,
    { ...stay, arrivalDate: "2027-02-01", departureDate: "2027-02-08", nightMinor: 20_000 },
    { ...stay, before: { ...empty, guests: "13:00" } },
    { ...stay, after: free },
    { ...stay, status: "cancelled" },
  ];

  it("counts the stays that could have had it on the day itself, and what it would have cost", () => {
    expect(offersLookBack(groupStays(past), on)).toEqual({
      stays: 4,
      currency: "EUR",
      // guests who left at 13:00 leave no hour once the home is clean; 10 % of 142 + 200 + 142
      early: { stays: 3, minor: 4_840 },
      late: { stays: 4, minor: 6_260 },
      night: { stays: 1, minor: 7_650 },
    });
  });

  it("keeps stays that look the same from here in one line", () => {
    const groups = groupStays(past);
    expect(groups.map((g) => g.count).sort((a, b) => a - b)).toEqual([1, 1, 2]);
    expect(JSON.stringify(groups)).not.toContain("2027");
  });

  it("adds no sums in two currencies", () => {
    const yen = { ...stay, currency: "JPY", sellsIn: "JPY", nightMinor: 14_200 };
    expect(offersLookBack(groupStays([stay, yen]), on)).toMatchObject({ stays: 2, currency: null });
    expect(offersLookBack([], on)).toMatchObject({ stays: 0, currency: null });
  });

  it("says the same whether the stays are looked at one by one or in groups", () => {
    const hhmm = (from: number, to: number) =>
      fc.integer({ min: from, max: to }).map((h) => `${String(h).padStart(2, "0")}:00`);
    const side = fc.record({
      guests: fc.option(hhmm(9, 17)),
      blocked: fc.boolean(),
      forSale: fc.boolean(),
      nights: fc.constantFrom([], [{ date: "2027-03-13", minor: 9_000, edge: true }]),
    });
    const one = fc
      .record({ before: side, after: side, night: fc.integer({ min: 0, max: 50_000 }) })
      .map(({ before, after, night }): OfferStay => ({
        ...stay,
        before,
        after,
        nightMinor: night,
      }));
    fc.assert(
      fc.property(fc.array(one, { maxLength: 12 }), (stays) => {
        const all = offersLookBack(groupStays(stays), on);
        const each = stays.map((s) => offersLookBack(groupStays([s]), on));
        for (const part of ["early", "late", "night"] as const)
          expect(all[part].stays).toBe(each.reduce((n, x) => n + x[part].stays, 0));
        expect(all.stays).toBe(stays.length);
      }),
    );
  });
});

describe("the preview of the settings page", () => {
  it("shows an offer as guests will see it, also when it is off or not open yet", () => {
    const early = { today: "2027-01-02", now: "09:00" };
    const off = offersFor(stay, DEFAULT_STAY_OFFERS, early);
    expect(off.every((o) => o.state === "closed")).toBe(true);
    const seen = offersPreview(stay, DEFAULT_STAY_OFFERS, early);
    expect(times(of("early_check_in", seen))).toEqual(["14:00", "13:00", "12:00", "11:00"]);
    expect(times(of("late_check_out", seen))).toEqual(["12:00", "13:00", "14:00", "15:00"]);
  });

  it("keeps the reasons that no setting changes", () => {
    const taken = { ...stay, before: { ...empty, guests: "13:00" } };
    const seen = offersPreview(taken, DEFAULT_STAY_OFFERS, morning);
    expect(of("early_check_in", seen)).toMatchObject({
      state: "closed",
      why: { kind: "guests_leave", at: "13:00", ready: "15:00" },
    });
  });
});
