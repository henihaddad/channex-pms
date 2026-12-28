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
  readCsv,
  type Cell,
  type ColumnKey,
  type Crypto,
  type ReportKey,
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
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  writeAbsence,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import {
  computeAlerts,
  dashboardKpis,
  reconcileStatements,
  rollup,
  snapshotSource,
} from "./analytics.js";
import { generateStatement, sendStatement } from "./owners.js";
import { reportFile } from "./report-files.js";
import { runReport } from "./reports.js";
import { reportsOverview } from "./reports-overview.js";

/**
 * M6 exit (spec 15, spec 11 §11.6): occupancy is identical from the KPI
 * function, the SQL rollup and the CSV export on random booking sets; nothing is
 * said about last year without a year of counts; the owner statement register
 * reconciles to the revenue report; alerts raise once and resolve.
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
const deps = {
  clock,
  crypto,
  log,
  mailer: { send: async () => undefined },
};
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
const cellOf = (table: ReportTable, row: { cells: Cell[] }, column: ColumnKey): Cell =>
  row.cells[table.columns.indexOf(column)] ?? null;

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
    writeAbsence(tx, ORG, {
      ...{ bookingId: third!.id, bookingRoomId: third!.booking_room_id },
      ...{ absent: true, by: null, at: clock.now().toString() },
    }),
  );
});
afterAll(() => handle.close());

describe("KPI engine over the rollups", () => {
  it("sync health and rooms per channel read the same inventory", async () => {
    const [summary, differing, rooms] = await asSystem(handle.db, ORG, (tx) =>
      Promise.all([
        new DrizzleSyncHealthRepository(tx, ORG).summary(clock.now().toString()),
        new DrizzleSyncHealthRepository(tx, ORG).differing(),
        new DrizzleChannelRepository(tx, ORG).roomsPerChannel(),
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

  it("Today's details agree with Today's counts and point at real bookings", async () => {
    for (const d of [day(3), day(10), day(17)]) {
      const [board, details, queue] = await repo((r) =>
        Promise.all([r.today(d), r.todayDetails(d), r.actionQueue(d)]),
      );
      expect(details.anyBooking).toBe(true);
      // one entry per booking that comes or goes today, and nothing sent or filled in yet
      expect(details.stays.size).toBeGreaterThanOrEqual(Math.max(board.arrivals, board.departures));
      expect(details.stays.size).toBeLessThanOrEqual(board.arrivals + board.departures);
      expect([...details.stays.values()].every((s) => !s.codeSent && !s.formDone)).toBe(true);
      expect(details.arrivalsFormsDone).toBe(0);
      // money of one currency stays one line
      expect(board.revenue.length).toBeLessThanOrEqual(1);
      expect(board.revenue.every((r) => r.currency === "EUR" && r.lastWeekMinor >= 0)).toBe(true);
      expect(details.unmapped === null).toBe(queue.unmapped === 0);
      expect(details.unassigned === null).toBe(queue.unassignedArrivals === 0);
      if (details.unassigned) expect(details.unassigned.propertyTitle).toBe("Harbour House");
      expect(details.failedPayouts.count).toBe(0);
      expect(details.statementsToReview.count).toBe(0);
    }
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
      const [names, ...printed] = readCsv(String(file.content)).map((r) => r.cells);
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
    expect(r1).toEqual({ checked: 1, mismatches: 0 });
    const register = await report("owner_statement_register", "2026-06-01", "2026-06-30");
    expect(cellOf(register, register.rows[0]!, "agrees")).toBe("yes");
    expect(register.rows[0]!.about).toEqual({ kind: "statement", id: st!.id });
    // a booking that lands after the statement was sent (not billed yet) breaks the reconciliation until the next statement restates it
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
    expect(r2.mismatches).toBe(1);
    const differs = await report("owner_statement_register", "2026-06-01", "2026-06-30");
    expect(cellOf(differs, differs.rows[0]!, "agrees")).toBe("no");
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
});
