import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  addBooks,
  alos,
  channelMix,
  compare,
  forecast,
  kpis,
  median,
  pace,
  pickup,
  shiftDate,
  type DailyFact,
  type OnTheBooks,
} from "./kpis.js";
import {
  cancellationSpike,
  lowOccupancy,
  nightsText,
  noisyTypes,
  reviewScoreDrop,
  statementMismatch,
  syncDegraded,
  zeroBookingChannel,
  type NearNight,
} from "./alerts.js";

const fact = (over: Partial<DailyFact> = {}): DailyFact => ({
  date: "2026-05-01",
  roomsAvailable: 10,
  roomsSold: 7,
  roomRevenueMinor: 70000,
  totalRevenueMinor: 80000,
  commissionMinor: 7000,
  withheldTaxMinor: 1000,
  bookingsCreated: 4,
  cancellations: 1,
  arrivals: 3,
  noShows: 0,
  directNights: 2,
  ...over,
});
const arbFact = fc
  .record({
    day: fc.integer({ min: 1, max: 28 }),
    roomsAvailable: fc.integer({ min: 0, max: 50 }),
    soldRatio: fc.double({ min: 0, max: 1, noNaN: true }),
    adr: fc.integer({ min: 0, max: 40000 }),
    extras: fc.integer({ min: 0, max: 20000 }),
    commissionBps: fc.integer({ min: 0, max: 2000 }),
    bookings: fc.integer({ min: 0, max: 10 }),
    cancellations: fc.integer({ min: 0, max: 3 }),
    arrivals: fc.integer({ min: 0, max: 10 }),
    noShows: fc.integer({ min: 0, max: 2 }),
  })
  .map((x) => {
    const sold = Math.min(x.roomsAvailable, Math.round(x.roomsAvailable * x.soldRatio));
    const room = sold * x.adr;
    return fact({
      date: `2026-05-${String(x.day).padStart(2, "0")}`,
      roomsAvailable: x.roomsAvailable,
      roomsSold: sold,
      roomRevenueMinor: room,
      totalRevenueMinor: room + x.extras,
      commissionMinor: Math.round((room * x.commissionBps) / 10_000),
      withheldTaxMinor: 0,
      bookingsCreated: x.bookings,
      cancellations: Math.min(x.cancellations, x.bookings),
      arrivals: x.arrivals,
      noShows: Math.min(x.noShows, x.arrivals),
      directNights: Math.min(sold, 1),
    });
  });

describe("KPI dictionary as code", () => {
  it("occupancy, ADR, RevPAR and net ADR follow the definitions exactly", () => {
    const k = kpis([fact()]);
    expect(k.occupancyBps).toBe(7000);
    expect(k.adrMinor).toBe(10000);
    expect(k.revparMinor).toBe(7000);
    expect(k.trevparMinor).toBe(8000);
    expect(k.netAdrMinor).toBe(Math.round((70000 - 7000 - 1000) / 7));
    expect(k.cancellationRateBps).toBe(2500);
    expect(k.directShareBps).toBe(Math.round((2 * 10_000) / 7));
    expect(kpis([]).occupancyBps).toBeNull();
    expect(alos(21, 4)).toBe(5.3);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([])).toBeNull();
  });

  it("the same facts give the same occupancy whether aggregated per day, per range or in any order (spec 11 §11.6)", () => {
    fc.assert(
      fc.property(fc.array(arbFact, { minLength: 1, maxLength: 40 }), (rows) => {
        const all = kpis(rows);
        const shuffled = kpis([...rows].reverse());
        expect(shuffled).toEqual(all);
        const sold = rows.reduce((a, r) => a + r.roomsSold, 0);
        const avail = rows.reduce((a, r) => a + r.roomsAvailable, 0);
        expect(all.occupancyBps).toBe(avail > 0 ? Math.round((sold * 10_000) / avail) : null);
        // RevPAR = occupancy × ADR, within rounding
        if (all.adrMinor !== null && all.occupancyBps !== null && all.revparMinor !== null)
          expect(
            Math.abs(all.revparMinor - (all.adrMinor * all.occupancyBps) / 10_000),
          ).toBeLessThanOrEqual(all.adrMinor / 10_000 + 1);
        // splitting the range and recombining totals is lossless
        const half = Math.floor(rows.length / 2);
        const a = kpis(rows.slice(0, half));
        const b = kpis(rows.slice(half));
        expect(a.roomsSold + b.roomsSold).toBe(all.roomsSold);
        expect(a.roomRevenueMinor + b.roomRevenueMinor).toBe(all.roomRevenueMinor);
      }),
      { numRuns: 300 },
    );
  });

  it("pickup compares the nights that were counted a week ago; pace waits for a year of counts", () => {
    const june: OnTheBooks = {
      // three of these nights belong to a property that joined yesterday
      nights: 10,
      revenueMinor: 100_000,
      weekAgo: { nights: 3, revenueMinor: 30_000, nightsNow: 7, revenueNowMinor: 72_000 },
      yearAgo: null,
    };
    expect(pickup(june)).toEqual({ nights: 4, revenueMinor: 42_000 });
    expect(pace(june)).toBeNull();
    expect(pickup({ ...june, weekAgo: null })).toBeNull();
    const withLastYear = { ...june, yearAgo: { nights: 8, revenueMinor: 90_000 } };
    expect(pace(withLastYear)).toEqual({ lastYearNights: 8, deltaBps: 2500 });
    // nothing to compare with a year without a single night
    expect(pace({ ...june, yearAgo: { nights: 0, revenueMinor: 0 } })).toEqual({
      lastYearNights: 0,
      deltaBps: null,
    });
    expect(
      forecast({
        otbNights: 7,
        pickupLast7: 4,
        daysOut: 30,
        cancellationRateBps: 1000,
        roomsAvailable: 30,
      }),
    ).toEqual({ nights: 22, occupancyBps: 7333 });
    expect(shiftDate("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("months add up, and half a last year is no last year", () => {
    const month = fc.record({
      nights: fc.nat(400),
      revenueMinor: fc.nat(9_999_999),
      weekAgo: fc.option(
        fc.record({
          nights: fc.nat(400),
          revenueMinor: fc.nat(9_999_999),
          nightsNow: fc.nat(400),
          revenueNowMinor: fc.nat(9_999_999),
        }),
        { nil: null, freq: 3 },
      ),
      yearAgo: fc.option(fc.record({ nights: fc.nat(400), revenueMinor: fc.nat(9_999_999) }), {
        nil: null,
        freq: 6,
      }),
    });
    let whole = 0;
    fc.assert(
      fc.property(fc.array(month, { maxLength: 6 }), (months) => {
        const all = addBooks(months);
        expect(all.nights).toBe(months.reduce((a, m) => a + m.nights, 0));
        const gains = months.map(pickup).filter((p) => p !== null);
        expect(pickup(all)?.nights ?? null).toBe(
          gains.length ? gains.reduce((a, p) => a + p.nights, 0) : null,
        );
        const complete = months.length > 0 && months.every((m) => m.yearAgo !== null);
        expect(pace(all) !== null).toBe(complete);
        if (complete && months.length > 1) whole += 1;
      }),
      { numRuns: 300 },
    );
    expect(whole).toBeGreaterThan(50);
  });

  it("channel mix, compare and alert rules", () => {
    const mix = channelMix([
      {
        channel: "booking_com",
        nights: 6,
        revenueMinor: 60000,
        commissionMinor: 9000,
        withheldTaxMinor: 3000,
        commissionEstimated: false,
      },
      {
        channel: "direct",
        nights: 4,
        revenueMinor: 44000,
        commissionMinor: 0,
        withheldTaxMinor: 0,
        commissionEstimated: false,
      },
    ]);
    expect(mix[0]!.nightShareBps).toBe(6000);
    // what a channel leaves is the same number the rate after fees is made of
    expect(mix[0]).toMatchObject({ netRevenueMinor: 48_000, netAdrMinor: 8000 });
    expect(mix[1]!.netAdrMinor).toBe(11000);
    const c = compare(kpis([fact()]), kpis([fact({ roomsSold: 5, roomRevenueMinor: 50000 })]));
    expect(c.roomsSold).toBe(4000);
    expect(
      lowOccupancy({
        propertyId: "p",
        propertyTitle: "P",
        rooms: 10,
        nights: [
          { date: "2026-05-09", occupancyBps: 3000, daysOut: 5, left: 7 },
          { date: "2026-05-10", occupancyBps: 3000, daysOut: 6, left: 7 },
          { date: "2026-05-11", occupancyBps: 3000, daysOut: 7, left: 7 },
          { date: "2026-05-12", occupancyBps: 9000, daysOut: 8, left: 1 },
        ],
      }),
    ).toMatchObject({
      type: "low_occupancy",
      key: "p",
      title: "P: 2 of the next 7 nights under 40%",
      detail: "Below 40% on 9 and 10 May. A lower price or a shorter minimum stay may fill them.",
      link: "/calendar?propertyId=p&from=2026-05-09",
    });
    expect(nightsText(["2026-11-30", "2026-12-02", "2026-12-01"])).toBe("30 Nov, 1 and 2 Dec");
    expect(nightsText(["2026-11-08"])).toBe("8 Nov");
    expect(
      lowOccupancy({
        propertyId: "p",
        propertyTitle: "P",
        rooms: 10,
        nights: [{ date: "2026-05-30", occupancyBps: 3000, daysOut: 20, left: 7 }],
      }),
    ).toBeNull();
    expect(
      cancellationSpike({
        propertyId: "p",
        propertyTitle: "P",
        channel: "expedia",
        recentRateBps: 3000,
        baselineRateBps: 1000,
        recentBookings: 10,
        recentCancelled: 3,
      }),
    ).not.toBeNull();
    expect(
      cancellationSpike({
        propertyId: "p",
        propertyTitle: "P",
        channel: "expedia",
        recentRateBps: 5000,
        baselineRateBps: 1000,
        recentBookings: 4,
        recentCancelled: 2,
      }),
    ).toBeNull();
    expect(
      statementMismatch({
        statementId: "s",
        propertyId: "p",
        propertyTitle: "P",
        period: "2026-04",
        statementMinor: 100,
        reportMinor: 100,
        follows: false,
      }),
    ).toBeNull();
    const differ = {
      statementId: "s",
      propertyId: "p",
      propertyTitle: "P",
      period: "2026-04",
      statementMinor: 12050,
      reportMinor: 100,
      currency: "EUR",
    };
    const facts = { statementMinor: 12050, reportMinor: 100, currency: "EUR" };
    const wrong = statementMismatch({ ...differ, follows: false });
    expect(wrong).toMatchObject({ severity: "critical", params: facts });
    expect(wrong?.params).not.toHaveProperty("nextMinor");
    // a stay that changed after the statement went out is put right by the next one
    expect(statementMismatch({ ...differ, follows: true })).toMatchObject({
      severity: "info",
      params: { ...facts, nextMinor: -11950 },
    });
    expect(
      noisyTypes([
        { type: "low_occupancy", raised: 20, actioned: 1 },
        { type: "sync_degraded", raised: 20, actioned: 10 },
      ]),
    ).toEqual(["low_occupancy"]);
  });
});

describe("an alert weighs what is usual (spec 11 ALRT-4)", () => {
  const home = { propertyId: "p", propertyTitle: "P" };
  const channel = {
    ...home,
    connectionId: "c",
    channel: "airbnb",
    lastBookingAt: "2026-04-01T00:00:00Z",
    activeSince: "2026-01-01T00:00:00Z",
    bookings: 40,
    usualDays: 4.2,
  };
  const on = (day: string) => `2026-${day}T00:00:00Z`;

  it("calls a channel quiet after five times its usual wait, and never before two weeks", () => {
    // every 4.2 days: quiet after 21
    expect(zeroBookingChannel({ ...channel, now: on("04-21") })).toBeNull();
    expect(zeroBookingChannel({ ...channel, now: on("04-22") })).toMatchObject({
      severity: "critical",
      title: "P: no airbnb booking for 21 days",
      detail:
        "It used to bring one every 4 days and has gone quiet: often a silent mapping or connectivity failure.",
      params: { days: 21, usual: 4 },
    });
    // several a day: still two weeks
    const busy = { ...channel, usualDays: 0.3 };
    expect(zeroBookingChannel({ ...busy, now: on("04-14") })).toBeNull();
    expect(zeroBookingChannel({ ...busy, now: on("04-15") })).toMatchObject({
      detail: expect.stringContaining("one every day ") as string,
    });
    // one a month: five months
    const slow = { ...channel, usualDays: 30 };
    expect(zeroBookingChannel({ ...slow, now: on("08-28") })).toBeNull();
    expect(zeroBookingChannel({ ...slow, now: on("08-29") })).not.toBeNull();
  });

  it("says nothing when nobody can say what is usual, or the channel is new here", () => {
    const now = on("12-01");
    expect(zeroBookingChannel({ ...channel, bookings: 2, now })).toBeNull();
    expect(
      zeroBookingChannel({ ...channel, lastBookingAt: null, bookings: 0, usualDays: null, now }),
    ).toBeNull();
    // it was connected last week, and its last booking came long before that
    expect(zeroBookingChannel({ ...channel, activeSince: on("11-24"), now })).toBeNull();
  });

  it("takes three cancellations for a trend, and two bad reviews for a month", () => {
    const spike = {
      ...home,
      channel: "airbnb",
      recentRateBps: 1700,
      baselineRateBps: 600,
      recentBookings: 6,
    };
    expect(cancellationSpike({ ...spike, recentCancelled: 1 })).toBeNull();
    expect(cancellationSpike({ ...spike, recentBookings: 18, recentCancelled: 3 })).not.toBeNull();
    const score = { ...home, recentAvg: 7, baselineAvg: 8.5 };
    expect(reviewScoreDrop({ ...score, recentReviews: 1, baselineReviews: 40 })).toBeNull();
    expect(reviewScoreDrop({ ...score, recentReviews: 2, baselineReviews: 3 })).toBeNull();
    expect(reviewScoreDrop({ ...score, recentReviews: 2, baselineReviews: 5 })).not.toBeNull();
  });

  it("speaks of nights that wait too long, whatever their number, and of none that are on their way", () => {
    expect(syncDegraded({ ...home, failed: 0, conflicted: 0, pending: 0 })).toBeNull();
    expect(syncDegraded({ ...home, failed: 0, conflicted: 0, pending: 1 })?.severity).toBe(
      "warning",
    );
    expect(syncDegraded({ ...home, failed: 2, conflicted: 0, pending: 0 })?.severity).toBe(
      "critical",
    );
  });
});

describe("empty nights worth an alert (spec 11 ALRT-3)", () => {
  const week = (sold: readonly boolean[], left: number | null = null): NearNight[] =>
    sold.map((is, daysOut) => ({
      date: `2026-05-${String(10 + daysOut)}`,
      daysOut,
      occupancyBps: is ? 10_000 : 0,
      left: left ?? (is ? 0 : 1),
    }));
  const home = { propertyId: "p", propertyTitle: "P" };
  const [x, o] = [true, false];

  it("speaks of a place with one room only when most of its week is free", () => {
    expect(lowOccupancy({ ...home, rooms: 1, nights: week([x, x, x, x, o, x, o]) })).toBeNull();
    expect(lowOccupancy({ ...home, rooms: 1, nights: week([x, o, x, o, x, o, o]) })).toBeNull();
    expect(lowOccupancy({ ...home, rooms: 1, nights: week([x, o, o, o, x, o, o]) })).toMatchObject({
      title: "P: 5 of the next 7 nights still free",
      detail:
        "Free on 11, 12, 13, 15 and 16 May. A lower price or a shorter minimum stay may fill them.",
      link: "/calendar?propertyId=p&from=2026-05-11",
      params: { count: 5, rooms: 1 },
    });
  });

  it("keeps quiet about nights nobody could book: the villa is sold whole, or the owner is there", () => {
    // its one night that is left is no reason to write to anybody
    const floor = [...week([o]), ...week([o, o, o, o, o, o, o], 0).slice(1)];
    expect(lowOccupancy({ ...home, rooms: 1, nights: floor })).toBeNull();
    const shut = week([o, o, o, o, o, o, o], 0);
    expect(lowOccupancy({ ...home, rooms: 1, nights: shut })).toBeNull();
    expect(lowOccupancy({ ...home, rooms: 6, nights: shut })).toBeNull();
  });

  it("names nights of this week only, each of them empty and for sale", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 12 }),
        fc.array(
          fc.record({
            occupancyBps: fc.option(fc.integer({ min: 0, max: 10_000 })),
            left: fc.integer({ min: 0, max: 12 }),
          }),
          { minLength: 0, maxLength: 14 },
        ),
        (rooms, raw) => {
          const nights = raw.map((n, daysOut) => ({
            ...n,
            daysOut,
            date: `2026-05-${String(10 + daysOut)}`,
          }));
          const alert = lowOccupancy({ ...home, rooms, nights });
          if (!alert) return;
          const named = String(alert.params!["dates"]).split(",");
          expect(named.length).toBeLessThanOrEqual(7);
          for (const date of named) {
            const n = nights.find((y) => y.date === date)!;
            expect(n.daysOut).toBeLessThan(7);
            expect(n.left).toBeGreaterThan(0);
            expect(n.occupancyBps).toBeLessThan(4000);
          }
        },
      ),
    );
  });
});
