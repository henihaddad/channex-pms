import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { LocalDate, OTA_CHANNELS, providerCode, usualCommissionBps } from "@pms/core";
import type { DbHandle } from "../client.js";
import { rawRows, withoutTenant } from "../tenant.js";
import { createTestDb } from "../testing/index.js";
import { providerCodeSql, usualCommissionSql } from "./channel-name.js";

/**
 * Which channel a booking belongs to and what that channel usually takes are decided in core and once
 * more in SQL, where a report adds up a year of bookings (spec 11 §11.1). They must never disagree.
 */
let handle: DbHandle;
beforeAll(async () => {
  handle = await createTestDb();
});
afterAll(() => handle.close());

/** Every channel Channex connects to, by the name it gives it. docs: channel-codes */
const known = (): string[] => {
  const page = readFileSync(
    new URL(
      "../../../../docs/vendor/channex/api-v.1-documentation__channel-codes.md",
      import.meta.url,
    ),
    "utf8",
  );
  return [...page.matchAll(/^\s*([A-Z0-9]{2,4})\s+-\s+([^\\\n]+)/gm)].map((m) => m[2]!);
};

const codesInSql = (names: ReadonlyArray<string | null>): Promise<string[]> =>
  withoutTenant(handle.db, async (tx) => {
    const rows = await rawRows<{ code: string }>(
      tx,
      sql`select ${providerCodeSql(sql`x.name`)} as code
          from jsonb_array_elements_text(${JSON.stringify(names)}::jsonb) with ordinality x(name, place) order by x.place`,
    );
    return rows.map((r) => r.code);
  });

describe("the channel of a booking, in the database", () => {
  it("is core's, for every channel Channex knows and for bookings of our own", async () => {
    const names = known();
    expect(names.length).toBeGreaterThan(500);
    const all = [
      ...names,
      ...["Booking.com", "BookingCom", "booking_com", "AirBNB", "Airbnb", "VRBO", "HomeAway"],
      ...["Expedia", "Hotels.com", "Offline", "direct", "Walk-in", "booking engine", "BE"],
      ...["", "  ", "محجوز", "予約", " \t予約\n", "--", "Hôtel & Co"],
      null,
    ];
    expect(await codesInSql(all)).toEqual(all.map((n) => providerCode(n)));
  });

  it("is core's for any name somebody may give a channel", async () => {
    // the same names every time, so that one that fails can be looked at
    let seed = 11;
    const below = (n: number): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % n;
    };
    const letters = [..."abkozBKOZ059 .-_/&'()éÜßçñعق予約\t"];
    const parts = ["booking", ".com", "airbnb", "hotels", "vrbo", "home", "away"];
    const some = (n: number, one: () => string): string =>
      Array.from({ length: below(n + 1) }, one).join("");
    const names = Array.from({ length: 4000 }, () =>
      some(4, () =>
        below(3) === 0
          ? parts[below(parts.length)]!
          : some(14, () => letters[below(letters.length)]!),
      ),
    );
    const codes = names.map((n) => providerCode(n));
    expect(codes.filter((c) => c === "direct").length).toBeGreaterThan(100);
    expect(codes.filter((c) => c === "booking_com" || c === "expedia").length).toBeGreaterThan(20);
    expect(await codesInSql(names)).toEqual(codes);
  });
});

describe("what a channel usually takes, in the database", () => {
  it("is core's on every day a reservation was made", async () => {
    const first = LocalDate.parse("2026-09-15");
    const asked = [...OTA_CHANNELS, "direct", "agoda", "other"].flatMap((channel) =>
      Array.from({ length: 80 }, (_, i) => ({ channel, day: first.plusDays(i).toString() })),
    );
    const rows = await withoutTenant(handle.db, (tx) =>
      rawRows<{ bps: number }>(
        tx,
        sql`select ${usualCommissionSql(sql`x.channel`, sql`x.day`)}::int as bps
            from jsonb_array_elements(${JSON.stringify(asked)}::jsonb) with ordinality e(one, place)
            cross join lateral (select e.one->>'channel' as channel, (e.one->>'day')::date as day) x order by e.place`,
      ),
    );
    expect(rows.map((r) => r.bps)).toEqual(asked.map((a) => usualCommissionBps(a.channel, a.day)));
    // one of them changed its rate in these days, so that the days are really read
    expect(new Set(rows.map((r) => r.bps)).size).toBeGreaterThan(OTA_CHANNELS.length);
  });
});
