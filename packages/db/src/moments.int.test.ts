import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeClock, Id } from "@pms/core";
import { connectPg, type DbHandle } from "./client.js";
import { onDaysThere, todayThere } from "./moments.js";
import { BOOKED_AT } from "./repositories/booked-at.js";
import { earliestToday, listingToday, portfolioToday, portfolioZone } from "./portfolio-day.js";
import { DrizzleReservationRepository } from "./repositories/reservations.js";
import * as schema from "./schema/index.js";
import { asSystem, rawRows, sql, withoutTenant, type Tx } from "./index.js";
import { createTestDb } from "./testing/index.js";

/**
 * The day it is (spec 11 §11.5): on the evening of 28 December in New York it is the 29th in
 * Lisbon and in every computer. The day belongs to the listing, whoever asks and wherever the
 * database runs.
 */
let handle: DbHandle;
const ORG = Id.next();
const crypto = {
  randomToken: () => "t",
  sha256Hex: (x: string) => x,
  fingerprint: (x: string) => `f:${x}`,
  seal: async (x: string) => x,
  open: async (x: string) => x,
};
/** 20:30 in New York, 01:30 in Lisbon. */
const EVENING = "2026-12-29T01:30:00Z";
const clock = new FakeClock(EVENING);
const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);

let made = 0;
async function listing(timezone: string): Promise<string> {
  const id = Id.next();
  made++;
  await run((tx) =>
    tx.execute(
      sql`insert into property (id, org_id, title, kind, currency, timezone, state, created_at)
          values (${id}, ${ORG}, ${`Home ${String(made)}`}, 'single_unit', 'EUR', ${timezone}, 'live',
            ${`2026-01-0${String(made)}T00:00:00Z`})`,
    ),
  );
  return id;
}
/** A stay the channel sold at `madeAt`, the way the feed writes it: UTC, without saying so. */
async function sold(
  propertyId: string,
  code: string,
  o: { madeAt: string; writtenAt?: string; cancelledAt?: string },
): Promise<void> {
  const id = Id.next();
  await run(async (tx) => {
    await tx.execute(
      sql`insert into booking (id, org_id, property_id, channex_booking_id, ota_name, ota_reservation_code, status,
            arrival_date, departure_date, currency, total_amount_minor, created_at, updated_at, last_revision_inserted_at)
          values (${id}, ${ORG}, ${propertyId}, ${id}, 'Airbnb', ${code}, ${o.cancelledAt ? "cancelled" : "new"},
            '2027-02-01', '2027-02-03', 'EUR', 20000, ${`${o.writtenAt ?? o.madeAt}Z`}, ${`${o.cancelledAt ?? o.madeAt}Z`},
            ${o.cancelledAt ?? o.madeAt})`,
    );
    await tx.insert(schema.bookingRevision).values({
      id: Id.next(),
      orgId: ORG,
      bookingId: id,
      channexRevisionId: Id.next(),
      systemId: id,
      revisionType: "new",
      insertedAt: o.madeAt,
      rawPayload: {},
      normalised: {},
    });
  });
}

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-day", country: "PT", defaultCurrency: "EUR" }),
  );
});
afterAll(() => handle.close());

describe("the day at the listings", () => {
  let york: string;
  let lisbon: string;

  it("is the one in London as long as there are none", async () => {
    expect(await run((tx) => portfolioZone(tx, ORG))).toBe("UTC");
    expect(String(await run((tx) => portfolioToday(tx, ORG, clock)))).toBe("2026-12-29");
    expect(String(await run((tx) => earliestToday(tx, ORG, clock)))).toBe("2026-12-29");
  });

  it("goes by the clock of most of them, and by the oldest when there are as many of each", async () => {
    york = await listing("America/New_York");
    lisbon = await listing("Europe/Lisbon");
    expect(await run((tx) => portfolioZone(tx, ORG))).toBe("America/New_York");
    expect(String(await run((tx) => portfolioToday(tx, ORG, clock)))).toBe("2026-12-28");

    const third = await listing("Europe/Lisbon");
    expect(await run((tx) => portfolioZone(tx, ORG))).toBe("Europe/Lisbon");
    expect(String(await run((tx) => portfolioToday(tx, ORG, clock)))).toBe("2026-12-29");
    // a night that is still going on somewhere is not over
    expect(String(await run((tx) => earliestToday(tx, ORG, clock)))).toBe("2026-12-28");

    // one that is gone has no say
    await run((tx) => tx.execute(sql`update property set archived_at = now() where id = ${third}`));
    expect(await run((tx) => portfolioZone(tx, ORG))).toBe("America/New_York");
  });

  it("is each listing's own for whatever is about that listing", async () => {
    expect(String(await run((tx) => listingToday(tx, york, clock)))).toBe("2026-12-28");
    expect(String(await run((tx) => listingToday(tx, lisbon, clock)))).toBe("2026-12-29");
    const days = await run((tx) =>
      rawRows<{ day: string }>(
        tx,
        sql`select ${todayThere(EVENING)}::text as day from property p
            where p.archived_at is null order by p.created_at`,
      ),
    );
    expect(days.map((d) => d.day)).toEqual(["2026-12-28", "2026-12-29"]);
  });
});

describe("the day on which something happened", () => {
  let york: string;
  let lisbon: string;
  const list = async (f: Parameters<DrizzleReservationRepository["list"]>[0], today: string) =>
    (await run((tx) => new DrizzleReservationRepository(tx, ORG, crypto).list(f, today))).rows
      .map((r) => r.otaReservationCode)
      .sort();

  beforeAll(async () => {
    york = await listing("America/New_York");
    lisbon = await listing("Europe/Lisbon");
    await sold(york, "NY-EVENING", { madeAt: "2026-12-29T01:30:00.250000" });
    await sold(lisbon, "LX-NIGHT", { madeAt: "2026-12-29T01:30:00.250000" });
    await sold(york, "NY-DAY", { madeAt: "2026-12-28T15:00:00.000000" });
    // a channel that is connected later brings its old bookings along
    await sold(lisbon, "LX-OLD", {
      madeAt: "2026-06-01T10:00:00.000000",
      writtenAt: "2026-12-28T10:00:00",
    });
    await sold(york, "NY-GONE", {
      madeAt: "2026-11-01T10:00:00.000000",
      cancelledAt: "2026-12-22T02:00:00.000000",
    });
    await sold(lisbon, "LX-GONE", {
      madeAt: "2026-11-01T10:00:00.000000",
      cancelledAt: "2026-12-22T02:00:00.000000",
    });
    await sold(lisbon, "LX-GONE-LONG-AGO", {
      madeAt: "2026-09-01T10:00:00.000000",
      cancelledAt: "2026-10-01T10:00:00.000000",
    });
  });

  it("is the guest's evening at the listing, not the server's next morning", async () => {
    const booked = (day: string) =>
      list({ dateType: "booked", from: day, to: day, limit: 50 }, "2026-12-29");
    expect(await booked("2026-12-28")).toEqual(["NY-DAY", "NY-EVENING"]);
    expect(await booked("2026-12-29")).toEqual(["LX-NIGHT"]);
    expect(await booked("2026-06-01")).toEqual(["LX-OLD"]);
  });

  it("counts a cancellation when it was cancelled, not when the stay was booked", async () => {
    // both were booked in November; at 21:00 on the 21st in New York, on the 22nd in Lisbon
    expect(await list({ view: "cancelled_this_week", limit: 50 }, "2026-12-28")).toEqual([
      "LX-GONE",
      "NY-GONE",
    ]);
    expect(await list({ view: "cancelled_this_week", limit: 50 }, "2026-12-29")).toEqual([
      "LX-GONE",
    ]);
  });

  it("reads the same whatever clock the database server lives by", async (t) => {
    if (handle.driver !== "pg") return t.skip();
    const [db] = await run((tx) =>
      rawRows<{ name: string }>(tx, sql`select current_database() as name`),
    );
    const url = new URL((process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL)!);
    url.pathname = `/${db!.name}`;
    url.searchParams.set("options", "-c TimeZone=Asia/Tokyo");
    const tokyo = connectPg(url.toString(), { max: 1 });
    try {
      const [plain] = await withoutTenant(tokyo.db, (tx) =>
        rawRows<{ zone: string }>(tx, sql`select current_setting('TimeZone') as zone`),
      );
      const rows = await asSystem(tokyo.db, ORG, (tx) =>
        rawRows<{ code: string }>(
          tx,
          sql`select b.ota_reservation_code as code from booking b join property p on p.id = b.property_id
              where ${onDaysThere(BOOKED_AT, "2026-12-28", "2026-12-29")} order by 1`,
        ),
      );
      expect({ zone: plain!.zone, codes: rows.map((r) => r.code) }).toEqual({
        zone: "Asia/Tokyo",
        codes: ["NY-DAY", "NY-EVENING"],
      });
    } finally {
      await tokyo.close();
    }
  });
});
