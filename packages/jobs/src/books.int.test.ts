import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  FakeClock,
  Id,
  ingestProperty,
  LocalDate,
  type Crypto,
  type OnTheBooks,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  DrizzleAnalyticsRepository,
  DrizzlePropertyRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { rollup, snapshotSource } from "./analytics.js";
import { runOtbSnapshots } from "./worker/otb-snapshot.js";

/**
 * Booked ahead (spec 11 §11.1, pickup and pace): how the books stood a week and a year ago. It comes
 * from the count of that night, or from the days the reservations were made and cancelled. Both have
 * to say the same, and the same as somebody who goes through the list of reservations by hand.
 */
let handle: DbHandle;
const ORG = Id.next();
const TODAY = "2026-06-10";
const WEEK_AGO = "2026-06-03";
const YEAR_AGO = "2025-06-10";
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2025-01-01T09:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const fake = new FakeProvider({ seed: 9, rules: [] }, 81_000);
fake.nowSource = () => clock.now().toString();
const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);

interface Place {
  id: string;
  roomTypeId: string;
  ratePlanId: string;
}
interface Stay {
  place: number;
  made: string;
  arrival: string;
  prices: number[];
  /** The day it was cancelled. */
  gone: string | null;
}
const places: Place[] = [];
const stays: Stay[] = [];

/** A listing that joins today. */
async function join(title: string): Promise<Place> {
  const made = await withTenant(
    handle.db,
    { orgId: ORG, actor: { type: "system", id: "t" } },
    (tx) =>
      createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, ORG),
          clock,
          orgId: ORG,
          horizonDays: 5,
          webhookCredentials: async () => ({ token: `tok-${title}`, secretSealed: "s:x" }),
        },
        {
          title,
          kind: "multi_unit",
          currency: "EUR",
          timezone: "Europe/Lisbon",
          roomTypes: [{ title: "Double", countOfRooms: 9, occAdults: 2, occChildren: 0 }],
          ratePlans: [{ title: "Standard", baseRateMinor: 9000 }],
        },
      ),
  );
  if (!made.ok) throw made.error;
  const { id } = made.value.property;
  // the real clock wrote when it joined
  await run((tx) =>
    tx.execute(
      sql`update property set state = 'live', created_at = ${clock.now().toString()} where id = ${id}`,
    ),
  );
  return {
    id,
    roomTypeId: made.value.roomTypes[0]!.id,
    ratePlanId: made.value.ratePlans[0]!.id,
  };
}

async function take(place: Place): Promise<void> {
  const repo = new BookingRepositoryPerCall(handle.db, ORG, crypto);
  await ingestProperty({ provider: fake, repo, clock, orgId: ORG, log }, place.id, {
    dedupeKey: `b:${place.id}:${clock.now().toString()}`,
    requestId: "b",
  });
}

/** The nights of a month that were booked on the morning of `on`, counted by hand. */
function byHand(
  among: readonly number[],
  first: string,
  end: string,
  on: string | null,
): Record<string, { nights: number; revenueMinor: number }> {
  const out: Record<string, { nights: number; revenueMinor: number }> = {};
  for (const s of stays) {
    const standing = on === null ? !s.gone : s.made < on && (s.gone === null || s.gone >= on);
    if (!among.includes(s.place) || !standing) continue;
    for (const [i, price] of s.prices.entries()) {
      const night = LocalDate.parse(s.arrival).plusDays(i).toString();
      if (night < first || night >= end) continue;
      const m = (out[night.slice(0, 7)] ??= { nights: 0, revenueMinor: 0 });
      m.nights += 1;
      m.revenueMinor += price;
    }
  }
  return out;
}

const booked = (from: string, to: string, among?: readonly number[]) =>
  run((tx) =>
    new DrizzleAnalyticsRepository(tx, ORG).booked({
      from,
      to,
      today: TODAY,
      ...(among ? { propertyIds: among.map((i) => places[i]!.id) } : {}),
    }),
  );
const NONE = { nights: 0, revenueMinor: 0 };

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "B", slug: "o-books", country: "PT", defaultCurrency: "EUR" }),
  );
  let seed = 11;
  const upTo = (n: number) => {
    seed = (seed * 48271) % 2147483647;
    return Math.floor((seed / 2147483647) * n);
  };
  for (const year of [2025, 2026])
    for (let i = 0; i < 45; i++) {
      const arrival = LocalDate.of(year, 6, 1).plusDays(upTo(88));
      const made = arrival.minusDays(1 + upTo(45));
      if (i % 3 === 0 && made.toString() < "2025-06-06") continue;
      const gone = upTo(4) === 0 ? made.plusDays(upTo(made.daysUntil(arrival))) : null;
      stays.push({
        place: i % 3 === 0 ? 1 : 0,
        made: made.toString(),
        arrival: arrival.toString(),
        prices: Array.from({ length: 1 + upTo(6) }, () => 5000 + upTo(9000)),
        gone: gone?.toString() ?? null,
      });
    }
  stays.push({
    place: 2,
    made: "2026-06-07",
    arrival: "2026-06-20",
    prices: [7000, 7000],
    gone: null,
  });

  // the two years as they went, with the nightly count of the two days that are compared with
  const joins = async (title: string) => places.push(await join(title));
  const events: Array<{ at: string; do: () => Promise<unknown> }> = [
    { at: "2025-01-01T09:00:00Z", do: () => joins("Harbour House") },
    // five days into the June that is compared with
    { at: "2025-06-05T09:00:00Z", do: () => joins("Old Mill") },
    // after the day a week ago
    { at: "2026-06-06T09:00:00Z", do: () => joins("New Loft") },
  ];
  const refs = new Map<Stay, string>();
  for (const s of stays) {
    const start = LocalDate.parse(s.arrival);
    events.push({
      at: `${s.made}T10:00:00Z`,
      do: () => {
        const place = places[s.place]!;
        const { bookingId } = fake.emitBooking({
          propertyId: place.id,
          roomTypeId: place.roomTypeId,
          ratePlanId: place.ratePlanId,
          arrivalDate: s.arrival,
          departureDate: start.plusDays(s.prices.length).toString(),
          days: Object.fromEntries(s.prices.map((p, i) => [start.plusDays(i).toString(), p])),
        });
        refs.set(s, bookingId);
        return take(place);
      },
    });
    if (s.gone)
      events.push({
        at: `${s.gone}T15:00:00Z`,
        do: () => {
          fake.cancelBooking(refs.get(s)!);
          return take(places[s.place]!);
        },
      });
  }
  for (const day of [YEAR_AGO, WEEK_AGO])
    events.push({
      at: `${day}T03:00:00Z`,
      do: () => runOtbSnapshots(handle.db, clock, snapshotSource(), log),
    });
  events.sort((a, b) => (a.at < b.at ? -1 : 1));
  for (const e of events) {
    clock.set(e.at);
    await e.do();
  }
  clock.set(`${TODAY}T09:00:00Z`);
  await rollup(
    { db: handle.db, clock, crypto, log, mailer: { send: async () => undefined } },
    ORG,
    "2025-05-01",
    "2026-09-30",
  );
}, 60_000);
afterAll(() => handle.close());

describe("how the books stood", () => {
  const [from, to] = ["2026-06-01", "2026-09-01"];

  it("is what the reservations say, with the count of that night and without it", async () => {
    // the stays are of the kind that tells the days apart
    const cancelledSince = stays.filter((s) => s.gone && s.gone >= YEAR_AGO && s.made < YEAR_AGO);
    expect(cancelledSince.length).toBeGreaterThan(1);
    expect(
      stays.filter((s) => s.made >= YEAR_AGO && s.arrival < "2025-09-01").length,
    ).toBeGreaterThan(3);

    const check = (months: Array<{ month: string; currency: string } & OnTheBooks>) => {
      const [now, was, is] = [
        byHand([0, 1, 2], from, to, null),
        byHand([0, 1], WEEK_AGO, to, WEEK_AGO),
        byHand([0, 1], WEEK_AGO, to, null),
      ];
      // nights that were over on that day count as they ended
      const [over, ahead] = [
        byHand([0, 1], "2025-06-01", YEAR_AGO, null),
        byHand([0, 1], YEAR_AGO, "2025-09-01", YEAR_AGO),
      ];
      expect(months.map((m) => m.month)).toEqual(["2026-06", "2026-07", "2026-08"]);
      for (const m of months) {
        const then = m.month.replace("2026", "2025");
        const [a, b] = [over[then] ?? NONE, ahead[then] ?? NONE];
        expect({ nights: m.nights, revenueMinor: m.revenueMinor }).toEqual(now[m.month] ?? NONE);
        expect(m.weekAgo).toEqual({
          ...(was[m.month] ?? NONE),
          nightsNow: (is[m.month] ?? NONE).nights,
          revenueNowMinor: (is[m.month] ?? NONE).revenueMinor,
        });
        expect(m.yearAgo).toEqual({
          nights: a.nights + b.nights,
          revenueMinor: a.revenueMinor + b.revenueMinor,
        });
      }
    };
    const counted = await booked(from, to);
    check(counted);
    await run(async (tx) => {
      const [n] = await rawRows<{ n: number }>(
        tx,
        sql`select count(distinct (property_id, snapshot_date))::int as n from otb_snapshot`,
      );
      expect(n!.n).toBe(4);
      await tx.execute(sql`delete from otb_snapshot`);
    });
    const workedOut = await booked(from, to);
    check(workedOut);
    expect(workedOut).toEqual(counted);
  });

  it("is not told where nothing was here", async () => {
    // the loft joined since: it gained nothing, and there is no year before
    const loft = await booked(from, to, [2]);
    expect(loft).toEqual([
      expect.objectContaining({ month: "2026-06", nights: 2, weekAgo: null, yearAgo: null }),
      expect.objectContaining({ month: "2026-07", nights: 0, weekAgo: null, yearAgo: null }),
      expect.objectContaining({ month: "2026-08", nights: 0, weekAgo: null, yearAgo: null }),
    ]);
    // half a June is not a June to compare with, the months after it are
    const mill = await booked(from, to, [1]);
    expect(mill.map((m) => m.yearAgo !== null)).toEqual([false, true, true]);
    expect(mill.every((m) => m.weekAgo !== null)).toBe(true);
  });

  it("takes the count of the night before when one was missed, and none that is too old", async () => {
    // a count that says something the reservations do not, so that it shows which one was read
    const countOn = (day: string) =>
      run(async (tx) => {
        await tx.execute(sql`delete from otb_snapshot`);
        await tx.insert(schema.otbSnapshot).values(
          [...Array(100).keys()].map((i) => ({
            orgId: ORG,
            propertyId: places[0]!.id,
            stayDate: LocalDate.parse(day).plusDays(i).toString(),
            snapshotDate: day,
            roomsAvailable: 9,
            roomsSold: 8,
            roomRevenueMinor: 80_000,
            currency: "EUR",
          })),
        );
      });
    const july = async () => (await booked("2026-07-01", "2026-08-01", [0]))[0]!.weekAgo!.nights;
    await countOn("2026-05-31");
    expect(await july()).toBe(8 * 31);
    await countOn("2026-05-30");
    expect(await july()).toBe(byHand([0], "2026-07-01", "2026-08-01", WEEK_AGO)["2026-07"]!.nights);
  });
});
