import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TableLimits } from "../connectivity/port.js";
import { disagreement } from "../inventory/ari.js";
import { LocalDate } from "../shared/local-date.js";
import {
  layers,
  limitsAsSeen,
  nightOf,
  rulesOfTable,
  takeOver,
  type RoomsThere,
  type TakeOverInput,
} from "./take-over.js";

const TODAY = "2026-12-28";
const night = (n: number) => LocalDate.parse(TODAY).plusDays(n).toString();
const TABLE: TableLimits = {
  ...{ days: 500, aheadDays: null },
  ...{ noticeDays: 0, noticeUntil: null, gapNights: 0 },
};

/** A night as Channex answers it. */
interface There {
  rate?: number;
  rooms?: number;
  stop?: boolean;
  arrival?: number;
  through?: number;
}
/** One flat with one plan, told night by night; `booked` nights came along as reservations. */
function flat(
  at: (n: number) => There,
  o: { days?: number; limits?: Partial<TableLimits>; booked?: number[]; rooms?: number } = {},
) {
  const limits = { ...TABLE, ...o.limits };
  const days = o.days ?? 730;
  const type: RoomsThere = {
    id: "room",
    rooms: o.rooms ?? 1,
    plans: ["plan"],
    free: new Map(
      Array.from({ length: days }, (_, n) => [
        night(n),
        (o.rooms ?? 1) - (o.booked ?? []).filter((b) => b === n).length,
      ]),
    ),
  };
  const table = Array.from({ length: limits.days }, (_, n) => ({ date: night(n), ...at(n) }));
  const input: TakeOverInput = {
    ...{ now: { today: TODAY, hour: 12 }, days, limits },
    there: {
      availability: table.map((t) => ({
        ...{ roomTypeId: "room", date: t.date, availability: t.rooms ?? 1 },
      })),
      restrictions: table.map((t) => ({
        ...{ ratePlanId: "plan", date: t.date, rate: t.rate ?? 0, maxStay: 0 },
        ...{ minStayArrival: t.arrival ?? 1, minStayThrough: t.through ?? t.arrival ?? 1 },
        ...{ closedToArrival: false, closedToDeparture: false, stopSell: t.stop ?? false },
      })),
    },
    types: [type],
  };
  const out = takeOver(input);
  const on = (n: number) => out.nights.find((c) => c.date === night(n))!;
  return { input, out, on };
}

describe("a calendar that comes from elsewhere", () => {
  it("has the prices and rules it had there, and nothing to send for them", () => {
    const { out, on } = flat((n) => ({ rate: 9000 + n, arrival: n % 7 === 4 ? 3 : 1, through: 1 }));
    expect(on(3)).toMatchObject({ values: { rate: 9003, minStay: 1 }, same: true });
    expect(on(4).values).toMatchObject({ rate: 9004, minStay: 3, minStayThrough: 1 });
    expect(out.nights.filter((c) => !c.same)).toHaveLength(230);
    expect(out.closed).toEqual([]);
    expect(out.endsAfter).toBeUndefined();
    // nights the table over there does not reach yet: priced like a year earlier, on sale when
    // they would have been there
    expect(on(500)).toMatchObject({ values: { rate: 9136, stopSell: false }, same: false });
    expect(out.rules.windowMonths).toBe(16);
    expect(flat(() => ({ rate: 9000 }), { limits: { days: 730 } }).out.rules).toMatchObject({
      windowMonths: null,
    });
  });

  it("keeps a night closed that nobody could book there, whatever the reason", () => {
    const { out, on } = flat((n) => ({
      ...(n === 20 ? {} : { rate: 9000 }),
      rooms: n >= 10 && n < 14 ? 0 : 1,
      stop: n === 30,
    }));
    // nobody is in and it was not for sale: closed by a person, and opened by one
    const shut = out.nights.filter((c) => c.values.stopSell && c.date < night(400));
    expect(shut.map((c) => c.date)).toEqual([10, 11, 12, 13, 20, 30].map(night));
    expect(on(10)).toMatchObject({ values: { rate: 9000 }, same: false, shut: true });
    expect(out.nights.filter((c) => c.shut)).toHaveLength(4);
    expect(out.closed).toEqual([]);
    // a night without a price has one to open it with, and stays shut until then
    expect(on(20)).toMatchObject({ values: { rate: 9000, stopSell: true }, same: false });
    expect(on(30)).toMatchObject({ values: { rate: 9000, stopSell: true }, same: true });
  });

  it("closes the same night a year later for what the rate says, not for who was in it", () => {
    const { on } = flat((n) => ({
      ...(n === 210 ? {} : { rate: 9000 }),
      ...{ rooms: n === 200 ? 0 : 1, stop: n === 220 },
    }));
    expect([200, 210, 220].map((n) => on(n).values.stopSell)).toEqual([true, true, true]);
    expect([564, 574, 584].map((n) => on(n).values.stopSell)).toEqual([false, true, true]);
  });

  it("does not mistake a night a guest has for one that was closed", () => {
    const { on } = flat((n) => ({ rate: 9000, rooms: n === 5 || n === 6 || n === 8 ? 0 : 1 }), {
      booked: [5, 6],
    });
    // on sale again when the guest cancels
    expect([5, 6, 8].map((n) => on(n).values.stopSell)).toEqual([false, false, true]);
    expect(on(5).same).toBe(true);
  });

  it("keeps back as many rooms of a type as were missing beside the ones on sale", () => {
    const { out, on } = flat((n) => ({ rate: 9000, rooms: [1, 1, 2, 1, 0][n] ?? 3 }), {
      ...{ rooms: 3, booked: [3] },
    });
    expect(out.closed.map((c) => [c.dateFrom, c.dateTo])).toEqual([
      [night(0), night(2)],
      [night(0), night(4)],
    ]);
    // the night on which none was left is a closed night, not three rooms
    expect([0, 1, 2, 3, 4, 5].map((n) => on(n).values.stopSell)).toEqual([
      ...[false, false, false, false],
      ...[true, false],
    ]);
  });

  it("rolls on where a program opened a night a day, and stops where a person had stopped", () => {
    const rolling = flat((n) => (n < 365 ? { rate: 9000 + n } : { rooms: 0 }));
    expect(rolling.out).toMatchObject({ rules: { windowMonths: 12 }, closed: [] });
    expect(rolling.out.endsAfter).toBeUndefined();
    expect(rolling.on(400).values).toMatchObject({ rate: 9036, stopSell: false });

    const season = flat((n) => (n < 200 ? { rate: 9000 } : { rooms: 0 }));
    expect(season.out).toMatchObject({ endsAfter: night(199), closed: [] });
    expect(season.out.rules.windowMonths).toBeNull();
    expect(season.out.nights.filter((c) => c.date > night(199) && !c.values.stopSell)).toEqual([]);

    // priced, and nobody could book it: somebody wanted that, however far ahead it is
    const sold = flat((n) => ({ rate: 9000, stop: n > 340 }));
    expect(sold.out).toMatchObject({ rules: { windowMonths: null }, endsAfter: night(340) });
    expect(sold.on(729).values.stopSell).toBe(true);
  });

  it("opens nothing at a place that sold nothing", () => {
    for (const at of [
      () => ({}),
      () => ({ rooms: 0, rate: 9000 }),
      () => ({ rate: 9000, stop: true }),
    ]) {
      const { out } = flat(at);
      expect(out.endsAfter).toBeNull();
      expect(out.closed).toEqual([]);
      expect(out.nights.every((c) => c.values.stopSell)).toBe(true);
    }
    // no price is made up either
    expect(flat(() => ({})).on(0).values).not.toHaveProperty("rate");
  });

  it("takes the nights the channel manager closed by itself for a rule, not for closed nights", () => {
    for (const lastOpen of [179, 180]) {
      const { out } = flat((n) => ({ rate: 9000, rooms: n > lastOpen || n < 3 ? 0 : 1 }), {
        limits: { aheadDays: 180, noticeDays: 2, noticeUntil: 18 },
      });
      // before six in the evening the third night is still open: it was closed by a person
      const shut = out.nights.filter((c) => c.values.stopSell).map((c) => c.date);
      expect(shut).toEqual([night(2)]);
      expect(out.endsAfter).toBeUndefined();
      expect(out.rules).toEqual({
        ...{ noticeDays: 2, noticeUntil: 18, windowMonths: 6 },
        ...{ gapNights: 0, keepRooms: 0, releaseDays: null },
      });
    }
    expect(rulesOfTable(TABLE)).toMatchObject({ noticeUntil: null, windowMonths: null });
    expect(
      [30, 60, 90, 180, 200, 365, 500, 730].map((aheadDays) => {
        return rulesOfTable({ ...TABLE, aheadDays }).windowMonths;
      }),
    ).toEqual([1, 2, 3, 6, 6, 12, 16, 24]);
  });

  it("believes the calendar rather than the settings about how many nights the notice closes", () => {
    const limits = { ...TABLE, noticeDays: 2, noticeUntil: 18 };
    const seen = (hour: number, firstOnSale: number) =>
      limitsAsSeen(
        limits,
        {
          availability: [0, 1, 2, 3, 4].map((n) => ({
            ...{ roomTypeId: "room", date: night(n), availability: n >= firstOnSale ? 1 : 0 },
          })),
        },
        { today: TODAY, hour },
      );
    expect(seen(12, 2)).toEqual(limits);
    expect(seen(12, 4)).toEqual(limits);
    expect(seen(12, 1)).toEqual({ ...limits, noticeDays: 1 });
    expect(seen(20, 3)).toEqual(limits);
    expect(seen(20, 2)).toEqual({ ...limits, noticeDays: 1 });
    expect(seen(20, 0)).toEqual({ ...limits, noticeDays: 0, noticeUntil: null });
  });

  it("sells no night that was not on sale, keeps every one that was, and claims to agree only where it does", () => {
    const there = fc.record({
      rate: fc.constantFrom(0, 0, 9000, 12000),
      rooms: fc.integer({ min: 0, max: 3 }),
      stop: fc.boolean(),
      arrival: fc.integer({ min: 1, max: 4 }),
      through: fc.integer({ min: 1, max: 4 }),
    });
    fc.assert(
      fc.property(
        fc.array(there, { minLength: 1, maxLength: 30 }),
        fc.array(fc.nat(29), { maxLength: 12 }),
        fc.integer({ min: 1, max: 40 }),
        (table, booked, days) => {
          const { input, out, on } = flat((n) => table[n]!, {
            ...{ days, rooms: 3, limits: { days: table.length } },
            booked: booked.filter((b, i) => booked.slice(0, i).filter((x) => x === b).length < 3),
          });
          for (let n = 0; n < Math.min(days, table.length); n += 1) {
            const t = table[n]!;
            const free = input.types[0]!.free.get(night(n))!;
            const shut = out.closed.filter(
              (c) => c.dateFrom <= night(n) && night(n) < c.dateTo,
            ).length;
            const { values, same } = on(n);
            const sells = free - shut > 0 && !values.stopSell && values.rate !== undefined;
            const sold = t.rooms > 0 && t.rate > 0 && !t.stop;
            if (sells) expect(sold).toBe(true);
            if (sold && free > 0) expect(sells).toBe(true);
            if (sells) expect([values.rate, free - shut <= t.rooms]).toEqual([t.rate, true]);
            const read = input.there.restrictions[n]!;
            if (same) expect(disagreement(values, read)).toEqual([]);
            expect(shut).toBeLessThanOrEqual(free);
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("a night as it is answered", () => {
  it("leaves out a maximum of nothing and says a minimum stay once when it is the same both ways", () => {
    const wire = { ratePlanId: "p", date: TODAY, rate: 12345, maxStay: 0, stopSell: true };
    expect(nightOf({ ...wire, minStayArrival: 2, minStayThrough: 2 })).toEqual({
      ...{ rate: 12345, minStay: 2, closedToArrival: false, closedToDeparture: false },
      stopSell: true,
    });
    expect(nightOf({ ...wire, rate: 0, minStayArrival: 0, maxStay: 14 })).toEqual({
      ...{ minStay: 1, maxStay: 14, closedToArrival: false, closedToDeparture: false },
      stopSell: true,
    });
  });
});

describe("rooms on nights as spans", () => {
  it("adds up to the same number of rooms every night", () => {
    fc.assert(
      fc.property(fc.array(fc.nat(4), { maxLength: 25 }), (rooms) => {
        const nights = rooms.map((_, n) => night(n));
        const spans = layers(nights, (d) => rooms[nights.indexOf(d)]!);
        const count = nights.map(
          (d) => spans.filter((s) => s.dateFrom <= d && d < s.dateTo).length,
        );
        expect(count).toEqual(rooms);
      }),
      { numRuns: 100 },
    );
  });
});
