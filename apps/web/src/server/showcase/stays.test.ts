import { LocalDate } from "@pms/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CHANGED_THEIR_MIND, KEPT, STORY, THREADS } from "./data";
import { UNWELCOME } from "./people";
import { drawStays, wordsOf, type ShowcaseStay } from "./stays";
import { places } from "./testing";

const DAY_MINUTES = 1_440;
const drawn = fc
  .record({
    seed: fc.integer({ min: 1, max: 2 ** 31 }),
    day: fc.integer({ min: 0, max: 1_500 }),
    pastDays: fc.integer({ min: 30, max: 400 }),
    futureDays: fc.integer({ min: 14, max: 200 }),
  })
  .map(({ seed, day, ...span }) => {
    const today = LocalDate.of(2026, 1, 1).plusDays(day);
    return { seed, today, ...span, stays: drawStays(places, { seed, today, ...span }) };
  });
const live = (stays: readonly ShowcaseStay[]) => stays.filter((s) => s.cancelled === null);
const SETTINGS = { numRuns: 25 };

describe("the stays of the sample", () => {
  it("nobody shares a night in one room, and nobody has one that is kept", () => {
    fc.assert(
      fc.property(drawn, ({ stays }) => {
        const taken = new Set<string>();
        for (const s of live(stays))
          for (let night = s.from; night < s.from + s.nights; night++) {
            expect(taken.has(`${s.unitId}:${String(night)}`)).toBe(false);
            taken.add(`${s.unitId}:${String(night)}`);
          }
        const nights = [...taken];
        for (const { listing, from, nights: n } of KEPT)
          for (let night = from; night < from + n; night++)
            expect(
              nights.some((t) => t.startsWith(`${listing}:`) && t.endsWith(`:${String(night)}`)),
            ).toBe(false);
      }),
      SETTINGS,
    );
  });

  it("everybody booked before now and before they came, and took it back after they booked", () => {
    fc.assert(
      fc.property(drawn, ({ stays }) => {
        for (const s of stays) {
          expect(s.nights).toBeGreaterThan(0);
          expect(s.booked).toBeGreaterThan(0);
          expect(s.booked).toBeGreaterThan(-s.from * DAY_MINUTES);
          expect(s.cancelled ?? 1).toBeGreaterThan(0);
          expect(s.cancelled ?? 0).toBeLessThan(s.booked);
          expect(s.adults).toBeGreaterThan(0);
          expect(s.adults + s.children).toBeLessThanOrEqual(s.room.sleeps);
        }
      }),
      SETTINGS,
    );
  });

  it("a guest comes back after they have left, and is nowhere twice at once", () => {
    fc.assert(
      fc.property(drawn, ({ stays }) => {
        const of = new Map<object, ShowcaseStay[]>();
        for (const s of live(stays)) of.set(s.guest, [...(of.get(s.guest) ?? []), s]);
        for (const theirs of of.values()) {
          const inOrder = theirs.sort((a, b) => a.from - b.from);
          for (const [i, s] of inOrder.entries())
            if (i > 0) {
              const before = inOrder[i - 1]!;
              expect(s.from).toBeGreaterThanOrEqual(before.from + before.nights);
              // booked again once they had been here
              expect(-s.booked).toBeGreaterThan((before.from + before.nights) * DAY_MINUTES);
            }
        }
      }),
      SETTINGS,
    );
  });

  it("the stays that conversations and doors tell of are there, in the language of the messages", () => {
    fc.assert(
      fc.property(drawn, ({ stays, futureDays }) => {
        const own = live(stays);
        for (const [key, told] of Object.entries(STORY))
          for (const { from, nights, language, soldBy, money } of told)
            if (from < futureDays)
              expect(
                own.find((s) => s.place.key === key && s.from === from),
                `${key} ${String(from)}`,
              ).toMatchObject({
                ...{ nights, guest: { language } },
                ...(soldBy ? { soldBy } : {}),
                ...(money ? { money } : {}),
              });
        for (const [key, money] of Object.entries(CHANGED_THEIR_MIND))
          expect(stays.find((s) => s.place.key === key && s.money === money)).toMatchObject({
            ...{ soldBy: "direct", cancelled: expect.any(Number) },
          });
        for (const t of THREADS.filter((x) => x.stay === "in_house"))
          expect(
            own.some((s) => s.place.key === t.listing && s.from < 0 && s.from + s.nights > 0),
          ).toBe(true);
      }),
      SETTINGS,
    );
  });

  it("four booked since yesterday, and one of them is a guest nobody wants back", () => {
    fc.assert(
      fc.property(drawn, ({ stays, pastDays }) => {
        const own = live(stays);
        expect(own.filter((s) => s.booked <= DAY_MINUTES).length).toBeGreaterThanOrEqual(4);
        const theirs = own.filter((s) => s.guest === UNWELCOME).sort((a, b) => a.from - b.from);
        // a sample of a few weeks may not know the first stay
        if (pastDays >= 100) expect(theirs).toHaveLength(2);
        if (theirs.length === 0) return;
        const [was, comes] = theirs as [ShowcaseStay, ShowcaseStay];
        expect(was.from + was.nights).toBeLessThan(0);
        expect(comes.from).toBeGreaterThan(0);
        expect(comes.booked).toBeLessThanOrEqual(DAY_MINUTES);
      }),
      SETTINGS,
    );
  });

  it("as much was booked ahead a year ago as is today", () => {
    const today = LocalDate.of(2026, 12, 29);
    const at = { seed: 20261227, today, pastDays: 400, futureDays: 150 };
    const own = live(drawStays(places, at));
    /** Nights of the ninety days after a day that were sold by then. */
    const onTheBooks = (day: number) =>
      own
        .filter((s) => s.booked >= -day * DAY_MINUTES)
        .reduce(
          (n, s) => n + Math.max(0, Math.min(s.from + s.nights, day + 90) - Math.max(s.from, day)),
          0,
        );
    const share = onTheBooks(0) / onTheBooks(-300);
    expect(share).toBeGreaterThan(0.75);
    expect(share).toBeLessThan(1.35);
  });
});

describe("what was said about the stays", () => {
  const said = drawn.map(({ seed, today, stays }) => ({
    stays,
    told: wordsOf(stays, { seed, today, nowMs: Date.parse(`${today.toString()}T10:00:00Z`) }),
  }));

  it("the first word is a new booking, and only who cancelled has a second", () => {
    fc.assert(
      fc.property(said, ({ stays, told }) => {
        expect(told).toHaveLength(stays.length);
        for (const { stay, words } of told) {
          expect(words.map((w) => w.revision.status)).toEqual(
            stay.cancelled === null ? ["new"] : ["new", "cancelled"],
          );
          expect([...words].sort((a, b) => a.at.localeCompare(b.at))).toEqual(words);
          const [{ revision }] = words;
          const nights = Object.values(revision.rooms[0]!.days);
          expect(nights).toHaveLength(stay.nights);
          expect(nights.reduce((a, b) => a + b, 0)).toBe(revision.amount);
        }
        const ids = told.flatMap(({ words }) => words.map((w) => w.revision.systemId));
        expect(new Set(ids).size).toBe(ids.length);
      }),
      SETTINGS,
    );
  });

  it("nobody could be reached: every address and number is one that nobody has", () => {
    fc.assert(
      fc.property(said, ({ told }) => {
        for (const { words } of told)
          for (const { revision } of words) {
            expect(revision.customer.email).toMatch(
              /^[a-z]+\.[a-z]+(\.\d+)?@([a-z]+\.[a-z]+\.example|example\.com)$/,
            );
            expect(revision.customer.phone).toMatch(/^\+\d{1,3} 000 \d{3} \d{3}$/);
          }
      }),
      SETTINGS,
    );
  });

  it("who booked with the host again can be told by their own address", () => {
    fc.assert(
      fc.property(said, ({ told }) => {
        const guests = new Map<string, ShowcaseStay["guest"]>();
        for (const { stay, words } of told) {
          if (stay.soldBy !== "direct") continue;
          const mail = words[0].revision.customer.email!;
          expect(guests.get(mail) ?? stay.guest).toBe(stay.guest);
          guests.set(mail, stay.guest);
        }
      }),
      SETTINGS,
    );
  });
});
