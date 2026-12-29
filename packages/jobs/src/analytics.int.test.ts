import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  daysBetween,
  FakeClock,
  Id,
  ingestProperty,
  kpis,
  LocalDate,
  REPORT_KEYS,
  shiftDate,
  splitCsvLine,
  type Cell,
  type ColumnKey,
  type Crypto,
  type ReportKey,
  type ReportRow,
  type ReportTable,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  DrizzleAnalyticsRepository,
  DrizzleChannelRepository,
  DrizzleSyncHealthRepository,
  DrizzleOwnerRepository,
  DrizzlePropertyRepository,
  DrizzleReservationRepository,
  DrizzleTodayRepository,
  inTurn,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import {
  computeAlerts,
  dashboardKpis,
  reconcileStatements,
  rollup,
  snapshotSource,
} from "./analytics.js";
import { markBrokenPending } from "./ari-events.js";
import { generateStatement, sendStatement } from "./owners.js";
import { reportFile } from "./report-files.js";
import { runReport } from "./reports.js";
import { reportsOverview } from "./reports-overview.js";

/**
 * M6 exit (spec 15, spec 11 §11.6): occupancy is identical from the KPI
 * function, the SQL rollup and the CSV export on random booking sets; nothing is
 * said about last year without a year of counts; the owner statement register
 * reconciles to the revenue report; alerts raise once and resolve. The reports
 * themselves and the ones that go out by mail: `reports.int.test.ts`.
 */
let handle: DbHandle;
const ORG = Id.next();
const STAFF = Id.next();
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-07-03T09:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const fake = new FakeProvider({ seed: 3, rules: [] });
fake.nowSource = () => clock.now().toString();
const deps = { clock, crypto, log, mailer: { send: async () => undefined } };
const props: Array<{ id: string; roomTypeId: string; ratePlanId: string }> = [];
const repo = <T>(fn: (r: DrizzleAnalyticsRepository) => Promise<T>) =>
  asSystem(handle.db, ORG, (tx) => fn(new DrizzleAnalyticsRepository(tx, ORG)));
async function ingest(propertyId: string): Promise<void> {
  const r = new BookingRepositoryPerCall(handle.db, ORG, crypto);
  await ingestProperty({ provider: fake, repo: r, clock, orgId: ORG, log }, propertyId, {
    dedupeKey: `t:${propertyId}:${String(clock.now().epochMilliseconds)}`,
    requestId: "t",
  });
}
const day = (i: number) => `2026-06-${String(i).padStart(2, "0")}`;
/** A report as the console runs it, both days included. */
const report = (
  key: ReportKey,
  first: string,
  last: string,
  about: { propertyId?: string; today?: string } = {},
) =>
  asSystem(handle.db, ORG, (tx) =>
    runReport(tx, ORG, crypto, {
      key,
      period: daysBetween(first, last),
      propertyId: about.propertyId ?? null,
      today: LocalDate.parse(about.today ?? last),
      names: true,
    }),
  );
const cellOf = (table: ReportTable, row: ReportRow, column: ColumnKey): Cell =>
  row.cells[table.columns.indexOf(column)] ?? null;
const column = (table: ReportTable, name: ColumnKey): Cell[] =>
  table.rows.map((r) => cellOf(table, r, name));

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-kpi", country: "PT", defaultCurrency: "EUR" }),
  );
  for (const [title, kind] of [
    ["Sea View", "single_unit"],
    ["Harbour House", "multi_unit"],
  ] as const) {
    const created = await withTenant(
      handle.db,
      { orgId: ORG, actor: { type: "system", id: "t" } },
      (tx) =>
        createProperty(
          {
            repo: new DrizzlePropertyRepository(tx, ORG),
            clock,
            orgId: ORG,
            horizonDays: 120,
            webhookCredentials: async () => ({ token: `tok-${title}`, secretSealed: "s:x" }),
          },
          {
            title,
            kind,
            currency: "EUR",
            timezone: "Europe/Lisbon",
            ...(kind === "multi_unit"
              ? {
                  roomTypes: [
                    { title: "Apartment", countOfRooms: 4, occAdults: 2, occChildren: 0 },
                  ],
                  ratePlans: [{ title: "Standard", baseRateMinor: 9000 }],
                }
              : {}),
          },
        ),
    );
    if (!created.ok) throw created.error;
    props.push({
      id: created.value.property.id,
      roomTypeId: created.value.roomTypes[0]!.id,
      ratePlanId: created.value.ratePlans[0]!.id,
    });
  }
  // the real clock wrote when they joined; here it is before that June
  await asSystem(handle.db, ORG, (tx) =>
    tx.update(schema.property).set({ state: "live", createdAt: "2026-05-01T00:00:00Z" }),
  );
  // a random-ish June: 14 bookings across both properties, a cancellation and a no-show
  let seed = 7;
  const rnd = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < 14; i++) {
    const p = props[i % 2]!;
    const start = 1 + Math.floor(rnd() * 24);
    const nights = 1 + Math.floor(rnd() * 4);
    const days: Record<string, number> = {};
    for (let n = 0; n < nights; n++) days[day(start + n)] = 8000 + Math.floor(rnd() * 6000);
    fake.emitBooking({
      propertyId: p.id,
      roomTypeId: p.roomTypeId,
      ratePlanId: p.ratePlanId,
      arrivalDate: day(start),
      departureDate: day(start + nights),
      days,
      otaName: i % 3 === 0 ? "Airbnb" : i % 3 === 1 ? "Booking.com" : "direct",
    });
  }
  for (const p of props) await ingest(p.id);
  fake.cancelBooking(fake.ledger.emitted[2]!.bookingId);
  await ingest(props[0]!.id);
  const [third] = await asSystem(handle.db, ORG, (tx) =>
    rawRows<{ id: string; booking_room_id: string }>(
      tx,
      sql`select b.id, br.id as booking_room_id from booking b join booking_room br on br.booking_id = b.id where b.channex_booking_id = ${fake.ledger.emitted[4]!.bookingId}`,
    ),
  );
  await asSystem(handle.db, ORG, (tx) =>
    tx.insert(schema.stayState).values({
      orgId: ORG,
      bookingRoomId: third!.booking_room_id,
      bookingId: third!.id,
      state: "no_show",
    }),
  );
});
afterAll(() => handle.close());

describe("KPI engine over the rollups", () => {
  it("sync health and rooms per channel read the same inventory", async () => {
    const [summary, differing, rooms] = await asSystem(handle.db, ORG, (tx) =>
      inTurn([
        () => new DrizzleSyncHealthRepository(tx, ORG).summary(clock.now().toString()),
        () => new DrizzleSyncHealthRepository(tx, ORG).differing(),
        () => new DrizzleChannelRepository(tx, ORG).roomsPerChannel(),
      ]),
    );
    expect(summary.perHour).toHaveLength(24);
    expect(summary.failedCells + summary.conflictedCells).toBe(differing.length);
    expect(summary.liveProperties).toBe(2);
    // every room type appears, with no channel connected in this fixture
    expect(new Set(rooms.map((r) => r.propertyTitle))).toEqual(
      new Set(["Sea View", "Harbour House"]),
    );
    expect(rooms.every((r) => r.adapterCode === null && r.otaRoomCodes.length === 0)).toBe(true);
  });

  it("Today counts the arrivals the bookings say, and tonight's rooms are the rollup's rooms", async () => {
    await rollup({ db: handle.db, ...deps }, ORG, "2026-06-01", "2026-06-30");
    for (const d of [day(3), day(10), day(17)]) {
      const n = await asSystem(handle.db, ORG, (tx) =>
        new DrizzleTodayRepository(tx, ORG).numbers(d),
      );
      const [real] = await asSystem(handle.db, ORG, (tx) =>
        rawRows<{ arrivals: number; departures: number; absent: number }>(
          tx,
          sql`select count(*) filter (where arrival_date = ${d})::int as arrivals, count(*) filter (where departure_date = ${d})::int as departures,
              (select count(*)::int from booking_room_day x join stay_state s on s.booking_room_id = x.booking_room_id
                where x.date = ${d} and x.status <> 'cancelled' and s.state = 'no_show') as absent
            from booking where status <> 'cancelled'`,
        ),
      );
      expect(n).toMatchObject({
        anyBooking: true,
        formsDone: 0,
        arrivals: real!.arrivals,
        departures: real!.departures,
      });
      expect(n.nights).toHaveLength(7);
      const facts = await repo((x) => x.daily({ from: d, to: n.nights[1]!.date }));
      const sum = (k: "roomsSold" | "roomsAvailable") => facts.reduce((a, f) => a + f[k], 0);
      expect(n.nights[0]!.rooms).toBe(sum("roomsAvailable"));
      // a no-show still holds its room on Today; the rollup does not count it as sold
      expect(n.nights[0]!.sold).toBe(sum("roomsSold") + real!.absent);
    }
  });

  it("the lists of the day say who has arrived, and a no-show is not in the house", async () => {
    const [stay] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ room: string; booking: string; on: string }>(
        tx,
        sql`select br.id as room, b.id as booking, b.arrival_date::text as "on" from booking_room br join booking b on b.id = br.booking_id
          where b.status <> 'cancelled' and b.departure_date > b.arrival_date
            and not exists (select 1 from stay_state ss where ss.booking_id = b.id) order by br.id limit 1`,
      ),
    );
    const { room, booking, on } = stay!;
    const states = async (key: "arrivals" | "in_house") =>
      column(await report(key, on, on), "state");
    const note = (state: "checked_in" | "no_show") =>
      asSystem(handle.db, ORG, (tx) =>
        new DrizzleReservationRepository(tx, ORG, crypto).setStayState(room, state, "test"),
      );
    const before = await states("in_house");
    expect(await states("arrivals")).not.toContain("checked_in");
    await note("checked_in");
    expect(await states("arrivals")).toContain("checked_in");
    expect(await states("in_house")).toHaveLength(before.length);
    await note("no_show");
    expect(await states("arrivals")).toContain("no_show");
    expect(await states("in_house")).toHaveLength(before.length - 1);
    await asSystem(handle.db, ORG, (tx) =>
      tx.execute(sql`delete from stay_state where booking_id = ${booking}`),
    );
  });

  it("a booking of two rooms counts as two rooms sold", async () => {
    const one = async () =>
      (
        await repo((x) =>
          x.daily({ from: "2026-08-10", to: "2026-08-11", propertyIds: [props[1]!.id] }),
        )
      )[0]!;
    const [seed] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ id: string }>(
        tx,
        sql`select br.id from booking_room br join booking b on b.id = br.booking_id
          where b.property_id = ${props[1]!.id} and b.status <> 'cancelled' limit 1`,
      ),
    );
    const night = (roomId: string) => sql`
      insert into booking_room_day (org_id, property_id, booking_room_id, room_type_id, date, amount_minor)
      values (${ORG}, ${props[1]!.id}, ${roomId}, ${props[1]!.roomTypeId}, '2026-08-10', 9000)`;
    const extra = Id.next();
    await asSystem(handle.db, ORG, async (tx) => {
      await tx.execute(night(seed!.id));
      await tx.execute(
        sql`insert into booking_room select (jsonb_populate_record(br, jsonb_build_object('id', ${extra}::text))).* from booking_room br where br.id = ${seed!.id}`,
      );
      await tx.execute(night(extra));
    });
    await rollup({ db: handle.db, ...deps }, ORG, "2026-08-10", "2026-08-10");
    expect(await one()).toMatchObject({ roomsSold: 2, roomRevenueMinor: 18000 });
    await asSystem(handle.db, ORG, async (tx) => {
      await tx.execute(sql`delete from booking_room_day where date = '2026-08-10'`);
      await tx.execute(sql`delete from booking_room where id = ${extra}`);
    });
    await rollup({ db: handle.db, ...deps }, ORG, "2026-08-10", "2026-08-10");
    expect((await one()).roomsSold).toBe(0);
  });

  it("occupancy agrees between the KPI function, the SQL aggregate and the CSV export (spec 11 §11.6)", async () => {
    const r = await rollup({ db: handle.db, ...deps }, ORG, "2026-06-01", "2026-07-05");
    expect(r.days).toBe(70);
    expect(r.nights).toBeGreaterThan(10);
    for (const scope of [null, props[0]!.id, props[1]!.id]) {
      const facts = await repo((x) =>
        x.daily({ from: "2026-06-01", to: "2026-07-01", propertyIds: scope ? [scope] : null }),
      );
      const fromFunction = kpis(facts).occupancyBps;
      const fromSql = await repo((x) => x.occupancyFromSql("2026-06-01", "2026-07-01", scope));
      expect(fromSql).toBe(fromFunction);
      const table = await report("kpi_summary", "2026-06-01", "2026-06-30", {
        ...(scope ? { propertyId: scope } : {}),
      });
      expect(table.rows).toHaveLength(scope ? 1 : 2);
      expect(cellOf(table, table.totals[0]!, "occupancy")).toBe(fromFunction);
      const file = reportFile(table, "csv", "en", {
        period: daysBetween("2026-06-01", "2026-06-30"),
        property: null,
        madeOn: "2026-07-03",
      });
      const [names, ...printed] = String(file.content)
        .replace(/^\uFEFF/, "")
        .trim()
        .split(/\r?\n/)
        .map((line) => splitCsvLine(line));
      expect(printed).toHaveLength(table.rows.length);
      // the export prints the same basis-point occupancy, for every property
      for (const [i, row] of table.rows.entries()) {
        const own = await repo((x) =>
          x.daily({ from: "2026-06-01", to: "2026-07-01", propertyIds: [row.about!.id] }),
        );
        const bps = kpis(own).occupancyBps;
        expect(cellOf(table, row, "occupancy")).toBe(bps);
        expect(printed[i]![names!.indexOf("Occupancy")]).toBe(
          bps === null ? "" : `${(bps / 100).toFixed(1)}%`,
        );
      }
    }
    // a no-show is not a sold night; a cancelled booking restates its stay dates to zero
    const facts = await repo((x) => x.daily({ from: "2026-06-01", to: "2026-07-01" }));
    const k = kpis(facts);
    expect(k.noShows).toBe(1);
    // the cancellation happened on 2026-07-03: it counts on that day, not in June (restatement only touches the stay dates)
    expect(k.cancellations).toBe(0);
    expect(
      kpis(await repo((x) => x.daily({ from: "2026-07-01", to: "2026-07-06" }))).cancellations,
    ).toBe(1);
    expect(k.roomsSold).toBeLessThan(
      fake.ledger.emitted.reduce((a, b) => a + Object.keys(b.rooms[0]!.days).length, 0),
    );
    // TRevPAR ≥ RevPAR, ADR × occupancy ≈ RevPAR
    expect(k.trevparMinor!).toBeGreaterThanOrEqual(k.revparMinor!);
    expect(Math.abs(k.revparMinor! - (k.adrMinor! * k.occupancyBps!) / 10_000)).toBeLessThanOrEqual(
      2,
    );
    // rerunning the rollup is idempotent
    const again = await rollup({ db: handle.db, ...deps }, ORG, "2026-06-01", "2026-07-05");
    expect(again.nights).toBe(r.nights);
    expect(
      (await repo((x) => x.daily({ from: "2026-06-01", to: "2026-07-01" }))).map(
        (f) => f.roomsSold,
      ),
    ).toEqual(facts.map((f) => f.roomsSold));
  });

  it("the Reports overview reads the same rollups: its weeks add back up to the window's nights", async () => {
    const o = await asSystem(handle.db, ORG, (tx) =>
      reportsOverview(tx, ORG, {
        today: LocalDate.parse("2026-06-30"),
        period: daysBetween("2026-06-01", "2026-06-30"),
        propertyIds: null,
      }),
    );
    // every listing's revenue adds up to the tile, the one that earned most first
    const earned = o.properties.map((p) => p.kpis.roomRevenueMinor);
    expect(earned).toHaveLength(2);
    expect(earned[0]).toBeGreaterThanOrEqual(earned[1]!);
    expect(earned[0]! + earned[1]!).toBe(o.kpis.current.roomRevenueMinor);
    // they joined in May: there is no year before to compare with
    expect(o.properties.map((p) => p.changeBps)).toEqual([null, null]);
    const facts = await repo((x) => x.daily({ from: "2026-06-01", to: "2026-07-01" }));
    expect(o.kpis.current.occupancyBps).toBe(kpis(facts).occupancyBps);
    expect(o.weeks.length).toBeLessThanOrEqual(13);
    expect(o.weeks.at(-1)?.monday).toBe("2026-06-29");
    const inWeeks = await repo((x) => x.daily({ from: o.weeks[0]!.monday, to: "2026-07-06" }));
    expect(o.weeks.reduce((a, w) => a + w.roomsSold, 0)).toBe(
      inWeeks.reduce((a, f) => a + f.roomsSold, 0),
    );
  });

  it("nothing is said about last year without a year of counts; pickup is what the counts gained", async () => {
    // two nightly snapshots a week apart, with a booking in between
    clock.set("2026-05-20T04:00:00Z");
    const src = snapshotSource();
    for (const p of props) {
      const rows = await asSystem(handle.db, ORG, (tx) =>
        src.onTheBooks(tx, p.id, LocalDate.parse("2026-05-20"), 60),
      );
      await asSystem(handle.db, ORG, (tx) =>
        tx.insert(schema.otbSnapshot).values(
          rows.map((r) => ({
            orgId: ORG,
            propertyId: p.id,
            stayDate: r.stayDate.toString(),
            snapshotDate: "2026-05-20",
            roomsAvailable: r.roomsAvailable,
            roomsSold: r.roomsSold,
            roomRevenueMinor: r.roomRevenueMinor,
            currency: r.currency,
          })),
        ),
      );
    }
    const before = (
      await asSystem(handle.db, ORG, (tx) =>
        src.onTheBooks(tx, props[0]!.id, LocalDate.parse("2026-06-28"), 1),
      )
    )[0]!;
    fake.emitBooking({
      propertyId: props[0]!.id,
      roomTypeId: props[0]!.roomTypeId,
      ratePlanId: props[0]!.ratePlanId,
      arrivalDate: "2026-06-28",
      departureDate: "2026-06-29",
      days: { "2026-06-28": 9900 },
    });
    await ingest(props[0]!.id);
    for (const p of props) {
      const rows = await asSystem(handle.db, ORG, (tx) =>
        src.onTheBooks(tx, p.id, LocalDate.parse("2026-05-27"), 60),
      );
      await asSystem(handle.db, ORG, (tx) =>
        tx.insert(schema.otbSnapshot).values(
          rows.map((r) => ({
            orgId: ORG,
            propertyId: p.id,
            stayDate: r.stayDate.toString(),
            snapshotDate: "2026-05-27",
            roomsAvailable: r.roomsAvailable,
            roomsSold: r.roomsSold,
            roomRevenueMinor: r.roomRevenueMinor,
            currency: r.currency,
          })),
        ),
      );
    }
    await rollup({ db: handle.db, ...deps }, ORG, "2026-06-01", "2026-06-30");
    const d = await asSystem(handle.db, ORG, (tx) =>
      dashboardKpis(tx, ORG, { from: "2026-06-01", to: "2026-07-01" }),
    );
    expect(before.roomsSold).toBe(0);
    const ahead = await report("pace_pickup", "2026-06-01", "2026-06-30", { today: "2026-05-27" });
    expect(ahead.rows).toHaveLength(1);
    expect(cellOf(ahead, ahead.rows[0]!, "month")).toBe("2026-06");
    expect(cellOf(ahead, ahead.rows[0]!, "pickup_7")).toBe(1);
    expect(cellOf(ahead, ahead.rows[0]!, "last_year_nights")).toBeNull();
    expect(cellOf(ahead, ahead.rows[0]!, "change")).toBeNull();
    expect(d.channels.map((c) => c.channel)).toContain("direct");
    expect(d.current.directShareBps).toBeGreaterThan(0);
  });

  it("the owner statement register reconciles to the revenue report; a mismatch becomes a critical alert", async () => {
    const ownerId = (
      await asSystem(handle.db, ORG, (tx) =>
        new DrizzleOwnerRepository(tx, ORG, crypto).createOwner({
          type: "individual",
          name: "Kpi Owner",
          email: "kpi@example.com",
          phone: null,
          address: {},
          taxId: null,
          locale: "en",
          notes: null,
        }),
      )
    ).id;
    const { agreementKey } = await asSystem(handle.db, ORG, (tx) =>
      new DrizzleOwnerRepository(tx, ORG, crypto).saveAgreement({
        ownerId,
        propertyId: props[0]!.id,
        unitIds: null,
        model: { kind: "commission_pct", rateBps: 2000 },
        commissionBasis: "gross",
        deductibles: {},
        cleaningFees: { kind: "kept" },
        ownerStays: { kind: "free" },
        ownerStayAllowanceNights: null,
        payout: { frequency: "monthly", dayOfMonth: 1, minimumMinor: 0, holdBackBps: 0 },
        vat: { onFee: false, rateBps: 0 },
        currency: "EUR",
        effectiveFrom: "2026-01-01",
        effectiveTo: null,
        createdBy: STAFF,
      }),
    );
    clock.set("2026-07-03T09:00:00Z");
    const st = await generateStatement(
      {
        db: handle.db,
        ...deps,
        payouts: {
          kind: "fake",
          createTransfer: async () => ({ providerRef: "", state: "paid" as const }),
          getTransfer: async () => ({ providerRef: "", state: "paid" as const }),
        },
      },
      ORG,
      agreementKey,
      { from: "2026-06-01", to: "2026-07-01" },
    );
    await asSystem(handle.db, ORG, (tx) =>
      new DrizzleOwnerRepository(tx, ORG, crypto).approve(st!.id, STAFF),
    );
    await sendStatement(
      {
        db: handle.db,
        ...deps,
        payouts: {
          kind: "fake",
          createTransfer: async () => ({ providerRef: "", state: "paid" as const }),
          getTransfer: async () => ({ providerRef: "", state: "paid" as const }),
        },
      },
      ORG,
      st!.id,
    );
    const r1 = await reconcileStatements({ db: handle.db, ...deps }, ORG);
    expect(r1).toEqual({ checked: 1, mismatches: 0, changed: 0 });
    const register = await report("owner_statement_register", "2026-06-01", "2026-06-30");
    expect(column(register, "agrees")).toEqual(["yes"]);
    expect(register.rows[0]!.about).toEqual({ kind: "statement", id: st!.id });
    // a booking that lands after the statement was sent is on none: only nights that were billed are put right later
    fake.emitBooking({
      propertyId: props[0]!.id,
      roomTypeId: props[0]!.roomTypeId,
      ratePlanId: props[0]!.ratePlanId,
      arrivalDate: "2026-06-29",
      departureDate: "2026-06-30",
      days: { "2026-06-29": 7700 },
    });
    await ingest(props[0]!.id);
    await rollup({ db: handle.db, ...deps }, ORG, "2026-06-01", "2026-06-30");
    const r2 = await reconcileStatements({ db: handle.db, ...deps }, ORG);
    expect(r2).toEqual({ checked: 1, mismatches: 1, changed: 0 });
    const differs = await report("owner_statement_register", "2026-06-01", "2026-06-30");
    expect(column(differs, "agrees")).toEqual(["no"]);
    const alerts = await repo((x) => x.alerts("open"));
    expect(alerts.some((a) => a.type === "statement_mismatch" && a.severity === "critical")).toBe(
      true,
    );
  });

  it("alerts raise once per condition, can be acknowledged, and resolve when the condition clears (ALRT-1)", async () => {
    // Harbour House has 4 rooms and nothing sold next week: low occupancy within 7 days
    clock.set("2026-06-26T09:00:00Z");
    await rollup({ db: handle.db, ...deps }, ORG, "2026-06-26", "2026-07-10");
    const first = await computeAlerts({ db: handle.db, ...deps }, ORG);
    expect(first.raised).toBeGreaterThan(0);
    const again = await computeAlerts({ db: handle.db, ...deps }, ORG);
    expect(again.raised).toBe(0);
    const open = await repo((x) => x.alerts("open"));
    // somebody deals with the other house; this one is left to fill up
    const low = open.find((a) => a.type === "low_occupancy" && !a.key.startsWith(props[1]!.id));
    expect(low).toBeDefined();
    expect(open.filter((a) => a.type === "low_occupancy")).toHaveLength(2);
    expect(low!.link).toMatch(/\/calendar\?propertyId=/);
    await repo((x) => x.setAlertState(low!.id, "actioned", STAFF));
    expect(
      (await repo((x) => x.alertStats())).find((s) => s.type === "low_occupancy")?.actioned,
    ).toBe(1);
    // fill the week with bookings: the condition clears and the open alerts resolve
    for (let d = 26; d <= 30; d++)
      for (let k = 0; k < 4; k++)
        fake.emitBooking({
          propertyId: props[1]!.id,
          roomTypeId: props[1]!.roomTypeId,
          ratePlanId: props[1]!.ratePlanId,
          arrivalDate: day(d),
          departureDate: d === 30 ? "2026-07-01" : day(d + 1),
          days: { [day(d)]: 9000 },
        });
    for (let d = 1; d <= 3; d++)
      for (let k = 0; k < 4; k++)
        fake.emitBooking({
          propertyId: props[1]!.id,
          roomTypeId: props[1]!.roomTypeId,
          ratePlanId: props[1]!.ratePlanId,
          arrivalDate: `2026-07-0${String(d)}`,
          departureDate: `2026-07-0${String(d + 1)}`,
          days: { [`2026-07-0${String(d)}`]: 9000 },
        });
    for (let i = 0; i < 4; i++) await ingest(props[1]!.id); // the feed is paged
    await rollup({ db: handle.db, ...deps }, ORG, "2026-06-26", "2026-07-10");
    const after = await computeAlerts({ db: handle.db, ...deps }, ORG);
    expect(after.resolved).toBeGreaterThan(0);
    const stillOpen = await repo((x) => x.alerts("open"));
    expect(
      stillOpen.filter(
        (a) =>
          a.type === "low_occupancy" &&
          a.key.startsWith(props[1]!.id) &&
          a.key < `${props[1]!.id}:2026-07-04`,
      ),
    ).toHaveLength(0);
  });

  it("says nothing about empty nights that nobody could book (ALRT-3)", async () => {
    const { id: home, roomTypeId } = props[0]!;
    await asSystem(handle.db, ORG, (tx) =>
      new DrizzlePropertyRepository(tx, ORG).seedAvailability(
        home as Id,
        roomTypeId as Id,
        "2026-07-20",
        7,
        1,
      ),
    );
    clock.set("2026-07-20T09:00:00Z");
    await rollup({ db: handle.db, ...deps }, ORG, "2026-07-20", "2026-07-30");
    const low = async () => {
      await computeAlerts({ db: handle.db, ...deps }, ORG);
      return (await repo((x) => x.alerts("open"))).filter(
        (a) => a.type === "low_occupancy" && a.key === home,
      );
    };
    const left = (n: number) =>
      asSystem(handle.db, ORG, (tx) =>
        tx.execute(
          sql`update availability_day set available = ${n} where property_id = ${home} and date >= '2026-07-20' and date < '2026-07-28'`,
        ),
      );
    await left(1);
    expect((await low()).map((a) => a.params)).toMatchObject([{ count: 7, rooms: 1 }]);
    await left(0);
    expect(await low()).toHaveLength(0);
    clock.set("2026-06-26T09:00:00Z");
  });

  it("an open alert keeps up with the facts instead of being raised twice (ALRT-1)", async () => {
    const tips = (count: number) => ({
      type: "price_tips" as const,
      key: "facts",
      propertyId: props[0]!.id,
      severity: "info" as const,
      title: `${String(count)} tips`,
      detail: "d",
      link: "/calendar/pricing",
      params: { place: "Sea View", count },
    });
    const mine = async () =>
      (await repo((x) => x.alerts("open"))).filter((a) => a.key === "facts").map((a) => a.params);
    expect(await repo((x) => x.raise([tips(12)], "2026-06-26"))).toBe(1);
    expect(await repo((x) => x.raise([tips(9)], "2026-06-28"))).toBe(0);
    expect(await mine()).toEqual([{ place: "Sea View", count: 9 }]);
    await repo((x) => x.resolveStale("price_tips", []));
    expect(await mine()).toEqual([]);
  });

  it("Send again takes the refused and differing nights, and leaves the others alone", async () => {
    const state = () =>
      asSystem(handle.db, ORG, (tx) =>
        rawRows<{ sync_state: string; n: number }>(
          tx,
          sql`select sync_state, count(*)::int as n from rate_day where rate_plan_id = ${props[0]!.ratePlanId} and date between '2026-07-20' and '2026-07-23' group by 1 order by 1`,
        ),
      );
    await asSystem(handle.db, ORG, (tx) =>
      tx.execute(sql`update rate_day set last_error = case when date = '2026-07-20' then 'validation' end,
          sync_state = case date when '2026-07-20' then 'failed' when '2026-07-21' then 'conflicted' else 'synced' end
        where property_id = ${props[0]!.id}`),
    );
    expect(await state()).toEqual([
      { sync_state: "conflicted", n: 1 },
      { sync_state: "failed", n: 1 },
      { sync_state: "synced", n: 2 },
    ]);
    const again = () =>
      asSystem(handle.db, ORG, (tx) =>
        markBrokenPending(tx, props[0]!.id, clock.now().epochMilliseconds),
      );
    expect(await again()).toBe(2);
    expect(await state()).toEqual([
      { sync_state: "pending", n: 2 },
      { sync_state: "synced", n: 2 },
    ]);
    expect(await again()).toBe(0);
  });

  it("a booking on Vrbo is told apart from Expedia, at Vrbo's usual share", async () => {
    fake.emitBooking({
      propertyId: props[1]!.id,
      roomTypeId: props[1]!.roomTypeId,
      ratePlanId: props[1]!.ratePlanId,
      arrivalDate: "2026-08-20",
      departureDate: "2026-08-21",
      days: { "2026-08-20": 20000 },
      otaName: "Vrbo",
    });
    await ingest(props[1]!.id);
    await rollup({ db: handle.db, ...deps }, ORG, "2026-08-20", "2026-08-20");
    const table = await report("channel_performance", "2026-08-20", "2026-08-20");
    expect(column(table, "channel")).toEqual(["vrbo"]);
    // booked in the summer of 2026, when Vrbo still kept 5 %
    expect(column(table, "commission")).toEqual([1000]);
    expect(column(table, "commission_basis")).toEqual(["estimated"]);
  });

  it("every report runs, names places instead of ids, and leaves the transaction whole", async () => {
    await asSystem(handle.db, ORG, (tx) =>
      tx.insert(schema.channelEvent).values({
        id: Id.next(),
        orgId: ORG,
        propertyId: props[0]!.id,
        type: "rate_error",
        severity: "p2",
        message: "too low",
        occurredAt: "2026-06-12T23:30:00Z",
      }),
    );
    const tables = await asSystem(handle.db, ORG, async (tx) => {
      const out = new Map<ReportKey, ReportTable>();
      for (const key of REPORT_KEYS) {
        const table = await runReport(tx, ORG, crypto, {
          key,
          period: daysBetween("2026-06-01", "2026-06-30"),
          today: LocalDate.parse("2026-06-10"),
          names: true,
        });
        for (const row of table.rows) expect(row.cells).toHaveLength(table.columns.length);
        out.set(key, table);
        // a query that failed quietly would leave nothing to be asked after it
        expect(await rawRows(tx, sql`select 1 as fine`)).toHaveLength(1);
      }
      return out;
    });
    // half past eleven at night in UTC is already the next day in Lisbon
    expect(tables.get("sync_health_history")!.rows.map((r) => r.cells)).toEqual([
      ["2026-06-13", "Sea View", "rate_error", 1],
    ]);
    expect(new Set(column(tables.get("daily_revenue")!, "property"))).toEqual(
      new Set(["Sea View", "Harbour House"]),
    );
  });
});

/** ANL-1, STMT-1: the net figures of a channel leave out what it takes from the price, and only that. */
describe("a tax that a channel withholds", () => {
  it("is in the rollup to the cent, without the tax the channel pays itself", async () => {
    const p = props[0]!;
    fake.emitBooking({
      propertyId: p.id,
      roomTypeId: p.roomTypeId,
      ratePlanId: p.ratePlanId,
      arrivalDate: "2026-09-05",
      departureDate: "2026-09-08",
      days: { "2026-09-05": 10_000, "2026-09-06": 10_000, "2026-09-07": 10_000 },
      otaName: "Booking.com",
      otaCommission: 4_500,
      taxes: [
        { name: "Withholding tax", amount: 600, isInclusive: true, withheldByOta: true },
        { name: "City tax", amount: 900, isInclusive: false, withheldByOta: true },
        { name: "VAT", amount: 1_100, isInclusive: true },
      ],
      services: [{ name: "Cleaning fee", amount: 5_000, isInclusive: false }],
    });
    await ingest(p.id);
    await rollup({ db: handle.db, ...deps }, ORG, "2026-09-01", "2026-09-30");
    const [total] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ withheld: string; revenue: string }>(
        tx,
        sql`select sum(withheld_tax_minor)::text as withheld, sum(room_revenue_minor)::text as revenue
            from agg_daily_kpi where property_id = ${p.id} and date between '2026-09-01' and '2026-09-30'`,
      ),
    );
    expect(total).toEqual({ withheld: "600", revenue: "30000" });
  });
});

describe("a connection and the bookings that came through it", () => {
  it("are matched whatever way the channel is spelled ('Booking.com', 'BookingCom')", async () => {
    const p = props[0]!;
    const connected = (adapterCode: string) =>
      asSystem(handle.db, ORG, (tx) =>
        tx.insert(schema.channelConnection).values({
          id: Id.next(),
          orgId: ORG,
          propertyId: p.id,
          adapterCode,
          settings: {},
          state: "active",
        }),
      );
    await connected("BookingCom");
    await connected("Expedia");
    // one that waits for a room, by each of the names that Channex uses (docs: bookings-collection)
    for (const [otaName, night] of [
      ["Booking.com", "2026-10-10"],
      ["BookingCom", "2026-10-11"],
      ["A-Expedia", "2026-10-12"],
    ] as const)
      fake.emitBooking({
        propertyId: p.id,
        roomTypeId: p.roomTypeId,
        ratePlanId: p.ratePlanId,
        arrivalDate: night,
        departureDate: shiftDate(night, 1),
        days: { [night]: 8_000 },
        otaName,
      });
    await ingest(p.id);
    const { health, rooms, silence, came } = await asSystem(handle.db, ORG, async (tx) => {
      await tx.execute(
        sql`update booking set mapping_state = 'unmapped_room' where property_id = ${p.id} and arrival_date >= '2026-10-10'`,
      );
      const channels = new DrizzleChannelRepository(tx, ORG);
      const [row] = await rawRows<{ booking: number; expedia: number }>(
        tx,
        sql`select count(*) filter (where ota_name ilike 'booking%')::int as booking, count(*) filter (where ota_name ilike '%expedia')::int as expedia
            from booking where property_id = ${p.id}`,
      );
      return {
        health: await channels.health(),
        rooms: await channels.roomsPerChannel(),
        silence: await new DrizzleAnalyticsRepository(tx, ORG).channelSilence(),
        came: row!,
      };
    });
    const of = <T extends { propertyId: string }>(list: T[], is: (x: T) => boolean) =>
      list.find((x) => x.propertyId === p.id && is(x));
    expect(came.booking).toBeGreaterThan(2);
    expect(of(health, (c) => c.adapterCode === "BookingCom")).toMatchObject({
      bookings7d: came.booking,
      bookings30d: came.booking,
      unmappedBookings: 2,
    });
    expect(of(health, (c) => c.adapterCode === "Expedia")).toMatchObject({
      bookings7d: 1,
      unmappedBookings: 1,
    });
    expect(of(rooms, (r) => r.adapterCode === "BookingCom")?.waitingBookings).toBe(2);
    expect(of(rooms, (r) => r.adapterCode === "Expedia")?.waitingBookings).toBe(1);
    expect(of(silence, (c) => c.channel === "BookingCom")?.bookings).toBe(came.booking);
  });
});

describe("a channel that has gone quiet (ALRT-4)", () => {
  it("is held against how often it used to bring a booking", async () => {
    const p = props[1]!;
    for (const [booked, arrives, leaves] of [
      ["2026-08-01T10:00:00Z", "2026-10-01", "2026-10-02"],
      ["2026-08-03T10:00:00Z", "2026-10-03", "2026-10-04"],
      ["2026-08-07T10:00:00Z", "2026-10-05", "2026-10-06"],
    ] as const) {
      clock.set(booked);
      fake.emitBooking({
        propertyId: p.id,
        roomTypeId: p.roomTypeId,
        ratePlanId: p.ratePlanId,
        arrivalDate: arrives,
        departureDate: leaves,
        days: { [arrives]: 9_000 },
        otaName: "Expedia",
      });
      await ingest(p.id);
    }
    await asSystem(handle.db, ORG, (tx) =>
      tx.insert(schema.channelConnection).values({
        id: Id.next(),
        orgId: ORG,
        propertyId: p.id,
        adapterCode: "Expedia",
        settings: {},
        state: "active",
        createdAt: "2026-01-01T00:00:00Z",
      }),
    );
    const quiet = (await repo((x) => x.channelSilence())).find((c) => c.propertyId === p.id);
    expect(quiet).toMatchObject({ channel: "Expedia", bookings: 3, usualDays: 3 });
    expect(Date.parse(quiet!.lastBookingAt!)).toBe(Date.parse("2026-08-07T10:00:00Z"));
    const about = async (now: string) => {
      clock.set(now);
      await computeAlerts({ db: handle.db, ...deps }, ORG);
      return (await repo((x) => x.alerts("open")))
        .filter((a) => a.type === "zero_booking_channel")
        .map((a) => a.params);
    };
    // every third day: two weeks are not enough, five times three days are
    expect(await about("2026-08-22T09:00:00Z")).toEqual([]);
    expect(await about("2026-08-22T11:00:00Z")).toMatchObject([
      { channel: "Expedia", days: 15, usual: 3 },
    ]);
  });
});
