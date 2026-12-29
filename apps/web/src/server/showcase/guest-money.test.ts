import { Id, LocalDate, localTime } from "@pms/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { moneyOfGuests, termsOf, type Books } from "./guest-money";
import type { SeededStay } from "./history";
import { drawStays, nightsOf } from "./stays";
import { places } from "./testing";

const ZONE = "Europe/Lisbon";
const sum = (all: ReadonlyArray<{ amountMinor: number }>): number =>
  all.reduce((n, x) => n + x.amountMinor, 0);

/** The money of a drawn sample, at some minute of some day. */
const drawn = fc
  .record({
    seed: fc.integer({ min: 1, max: 2 ** 31 }),
    day: fc.integer({ min: 0, max: 1_500 }),
    minute: fc.integer({ min: 0, max: 1_439 }),
    pastDays: fc.integer({ min: 45, max: 200 }),
  })
  .map(({ seed, day, minute, pastDays }) => {
    const nowMs = Date.parse(`${LocalDate.of(2026, 1, 1).plusDays(day).toString()}T00:00:00Z`);
    const now = { orgId: "org", userId: "host", nowMs: nowMs + minute * 60_000 };
    const today = LocalDate.parse(localTime(now.nowMs, ZONE).date);
    const stays = drawStays(places, { seed, today, pastDays, futureDays: 90 }).map(
      (s): SeededStay => ({
        ...{ ...s, bookingId: Id.next(), guestId: Id.next(), roomId: Id.next() },
        ...{ remoteId: Id.next(), otaName: s.soldBy, absent: false },
        nightsMinor: Object.values(nightsOf(s, today)).reduce((a, b) => a + b, 0),
      }),
    );
    const { houses } = termsOf(places);
    const books = moneyOfGuests(stays, houses, { ...now, today });
    return { ...now, today, stays, books, direct: stays.filter((s) => s.soldBy === "direct") };
  });
const SETTINGS = { numRuns: 40 };

/** Everything that is written about one stay. */
function booksOf(books: Books, s: SeededStay) {
  const folioIds = books.folios.filter((f) => f.bookingId === s.bookingId).map((f) => f.id);
  return {
    folioIds,
    lines: books.lines.filter((l) => folioIds.includes(l.folioId)),
    payments: books.payments.filter((p) => folioIds.includes(p.folioId)),
    instalments: books.instalments.filter((i) => i.bookingId === s.bookingId),
    deposits: books.deposits.filter((d) => d.bookingId === s.bookingId),
  };
}

describe("what guests of the sample paid", () => {
  it("what a guest owes is what the plan still asks them for", () => {
    fc.assert(
      fc.property(drawn, ({ direct, books }) => {
        for (const s of direct.filter((x) => x.cancelled === null)) {
          const { folioIds, lines, payments, instalments, deposits } = booksOf(books, s);
          expect(folioIds).toHaveLength(1);
          const owed = s.nightsMinor + sum(lines) - sum(payments);
          if (deposits.length === 0) {
            // at the desk: everything when they come, nothing before
            expect(owed === 0).toBe(payments.length > 0);
            expect(instalments).toEqual([]);
          } else {
            const open = instalments.filter((i) => i.state === "scheduled");
            // a transfer that is under way has left no trace yet
            expect([sum(open), 0].includes(owed)).toBe(true);
            if (s.from + s.nights < -3) expect(owed).toBe(0);
          }
        }
      }),
      SETTINGS,
    );
  });

  it("whoever cancelled has their money back, but for the one who waits for a transfer", () => {
    fc.assert(
      fc.property(drawn, ({ direct, books }) => {
        for (const s of direct.filter((x) => x.cancelled !== null)) {
          const { lines, payments, instalments, deposits } = booksOf(books, s);
          expect(lines).toEqual([]);
          expect(instalments.filter((i) => i.state === "scheduled")).toEqual([]);
          expect(deposits.map((d) => d.state)).toEqual(["waived"]);
          if (s.money === "to_send") expect(sum(payments)).toBeGreaterThan(0);
          else expect(sum(payments)).toBe(0);
        }
      }),
      SETTINGS,
    );
  });

  it("nothing has happened that is still to come, and nothing before the guest booked", () => {
    fc.assert(
      fc.property(drawn, ({ direct, stays, books, nowMs }) => {
        const booked = new Map(stays.map((s) => [s.bookingId, nowMs - s.booked * 60_000]));
        const folios = new Map(books.folios.map((f) => [f.id, booked.get(f.bookingId!)!]));
        const when = [
          ...books.payments.map((p) => [folios.get(p.folioId)!, p.receivedAt] as const),
          ...books.lines.map((l) => [folios.get(l.folioId)!, l.createdAt] as const),
          ...books.instalments.flatMap((i) =>
            [i.settledAt, i.triedAt, i.askedAt].map((t) => [booked.get(i.bookingId)!, t] as const),
          ),
          ...books.deposits.flatMap((d) =>
            [d.heldAt, d.settledAt, d.askedAt].map((t) => [booked.get(d.bookingId)!, t] as const),
          ),
          ...books.tries.map((t) => [booked.get(t.bookingId ?? "")!, t.settledAt] as const),
        ];
        expect(direct.length).toBeGreaterThan(0);
        for (const [from, t] of when) {
          if (!t) continue;
          expect(Date.parse(t)).toBeGreaterThanOrEqual(from);
          expect(Date.parse(t)).toBeLessThanOrEqual(nowMs + 3_000);
        }
      }),
      SETTINGS,
    );
  });

  it("a deposit is there while they stay and goes back once they have left", () => {
    fc.assert(
      fc.property(drawn, ({ direct, books }) => {
        for (const s of direct.filter((x) => x.cancelled === null)) {
          const [deposit, ...more] = booksOf(books, s).deposits;
          expect(more).toEqual([]);
          if (!deposit) expect(s.place.listing.kind).toBe("multi_unit");
          else if (s.from + s.nights < -8)
            expect(deposit.state).toBe(s.money === "broken" ? "part_kept" : "returned");
          else if (s.from < -1 && s.from + s.nights > 0) expect(deposit.state).toBe("held");
          else if (s.from > 7) expect(deposit.state).toBe("asked");
        }
      }),
      SETTINGS,
    );
  });

  it("has every story: a refused card, one who has not paid, a refund, a lamp, two who cancelled", () => {
    fc.assert(
      fc.property(drawn, ({ direct, books }) => {
        const of = (money: NonNullable<SeededStay["money"]>) => {
          const [s, ...more] = direct.filter((x) => x.money === money);
          expect(more).toEqual([]);
          return booksOf(books, s!);
        };
        expect(of("refused").instalments.filter((i) => i.lastError)).toHaveLength(1);
        expect(of("waits").payments).toEqual([]);
        expect(of("waits").instalments.some((i) => i.asks! > 0)).toBe(true);
        expect(of("sorry").payments.filter((p) => p.refundOf)).toMatchObject([
          { amountMinor: -4_000, state: "refunded" },
        ]);
        expect(of("broken").deposits).toMatchObject([{ state: "part_kept", keptMinor: 4_500 }]);
        expect(of("back").payments.some((p) => p.refundOf)).toBe(true);
        expect(of("to_send").payments.some((p) => p.refundOf)).toBe(false);
      }),
      SETTINGS,
    );
  });
});
