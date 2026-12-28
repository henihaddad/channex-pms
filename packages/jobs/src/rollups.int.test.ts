import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Id } from "@pms/core";
import { DrizzleAnalyticsRepository, DrizzleOwnerRepository, sql } from "@pms/db";
import {
  computeAlerts,
  freshRollups,
  nightlyRollups,
  reconcileStatements,
  sendScheduledReports,
  type AnalyticsDeps,
} from "./analytics.js";
import { openTestHouse, type Listing, type TestHouse } from "./house.fixtures.js";
import { generateStatement, sendStatement } from "./owners.js";

/**
 * The figures behind every report keep up by themselves (spec 11 §11.5): during the day the listings
 * where something happened, every night all of them, and whatever a night left out.
 */
let h: TestHouse;
let loft: Listing;
let studio: Listing;
let deps: AnalyticsDeps;
const mails: Array<{ to: string; name: string }> = [];
let refuses = "";

const fresh = () => freshRollups(deps, h.ORG);
const NOBODY = { orgs: 0, listings: 0 };
const ONE = { orgs: 1, listings: 1 };
const figures = async (home: Listing, from: string, to: string) =>
  (
    await h.run((tx) =>
      new DrizzleAnalyticsRepository(tx, h.ORG).daily({ from, to, propertyIds: [home.propertyId] }),
    )
  ).map((d) => ({ date: d.date, sold: d.roomsSold, available: d.roomsAvailable }));
const sold = async (home: Listing, from: string, to: string) =>
  (await figures(home, from, to)).filter((d) => d.sold > 0).map((d) => d.date);

/** Hours go by: whatever is written down in the database becomes that much older. */
async function pass(hours: number): Promise<void> {
  for (const [table, column] of [
    ["agg_daily_kpi", "computed_at"],
    ["booking", "updated_at"],
    ["stay_state", "updated_at"],
    ["folio_line", "created_at"],
    ["unit_block", "created_at"],
    ["unit_block", "cancelled_at"],
    ["room_type", "updated_at"],
  ] as const)
    await h.query(
      sql`update ${sql.raw(table)} set ${sql.raw(column)} = ${sql.raw(column)} - make_interval(hours => ${hours}) where org_id = ${h.ORG}`,
    );
}

/** Hours after the last thing that happened the figures are worked out, and then there is nothing to do. */
async function settle(): Promise<void> {
  await pass(1);
  await fresh();
  expect(await fresh()).toEqual(NOBODY);
}

beforeAll(async () => {
  h = await openTestHouse("o-rollups");
  h.clock.set("2026-12-20T09:00:00Z");
  loft = await h.newListing({ flats: 2 });
  studio = await h.newListing();
  // the database has a clock of its own
  await h.query(
    sql`update property set created_at = '2026-11-20T10:00:00Z' where org_id = ${h.ORG}`,
  );
  deps = {
    db: h.handle.db,
    clock: h.clock,
    crypto: h.crypto,
    log: h.log,
    mailer: {
      send: async (m) => {
        if (m.to === refuses) throw new Error("550 no such mailbox");
        mails.push({ to: m.to, name: m.params.name! });
      },
    },
  };
});
afterAll(() => h.close());

describe("figures that keep up by themselves", () => {
  it("begin with every listing, and with the first stay there is", async () => {
    h.use(loft);
    await h.direct("2026-05-01", "2026-05-03", { code: false });
    await h.direct("2026-12-22", "2026-12-24", { code: false });
    expect(await fresh()).toEqual({ orgs: 1, listings: 2 });
    expect(await sold(loft, "2026-01-01", "2027-02-01")).toEqual([
      "2026-05-01",
      "2026-05-02",
      "2026-12-22",
      "2026-12-23",
    ]);
    // a listing that was added in November was no empty home in the spring
    const [firstOfLoft] = await figures(loft, "2026-01-01", "2027-02-01");
    const [firstOfStudio] = await figures(studio, "2026-01-01", "2027-02-01");
    expect([firstOfLoft?.date, firstOfStudio?.date]).toEqual(["2026-05-01", "2026-11-20"]);
  });

  it("follow whatever happens, at the listing where it happens", async () => {
    await settle();
    const booked = await h.direct("2026-12-28", "2026-12-30", { code: false });
    expect(await fresh()).toEqual(ONE);
    expect(await sold(loft, "2026-12-25", "2027-02-01")).toEqual(["2026-12-28", "2026-12-29"]);

    const happens: Array<[string, () => Promise<unknown>]> = [
      [
        "nobody showed up",
        () =>
          h.query(sql`insert into stay_state (org_id, booking_room_id, booking_id, state)
            select ${h.ORG}, id, booking_id, 'no_show' from booking_room where booking_id = ${booked}`),
      ],
      [
        "something is charged",
        () =>
          h.query(sql`insert into folio_line (id, org_id, folio_id, date, kind, description, amount_minor, posting_key)
            select ${Id.next()}, ${h.ORG}, id, '2026-12-28', 'extra', 'Late check-out', 2500, ${Id.next()}
            from folio where booking_id = ${booked}`),
      ],
      [
        "a room is closed",
        () =>
          h.query(sql`insert into unit_block (id, org_id, property_id, room_type_id, date_from, date_to, reason)
            values (${Id.next()}, ${h.ORG}, ${loft.propertyId}, ${loft.roomTypeId}, '2027-01-10', '2027-01-12', 'renovation')`),
      ],
      [
        "and open again",
        () =>
          h.query(
            sql`update unit_block set cancelled_at = now() where property_id = ${loft.propertyId}`,
          ),
      ],
      [
        "there is one more room",
        () =>
          h.query(
            sql`update room_type set count_of_rooms = 3, updated_at = now() where id = ${loft.roomTypeId}`,
          ),
      ],
    ];
    if ((await h.query(sql`select 1 from folio where booking_id = ${booked}`)).length === 0)
      await h.query(
        sql`insert into folio (id, org_id, property_id, booking_id, currency) values (${Id.next()}, ${h.ORG}, ${loft.propertyId}, ${booked}, 'EUR')`,
      );
    for (const [what, so] of happens) {
      await settle();
      await so();
      expect(await fresh(), what).toEqual(ONE);
    }
    expect(await sold(loft, "2026-12-25", "2027-02-01")).toEqual([]);
    expect(await figures(loft, "2027-01-10", "2027-01-11")).toEqual([
      { date: "2027-01-10", sold: 0, available: 3 },
    ]);
  });

  it("make up for a night on which the worker did not run", async () => {
    await pass(1);
    await nightlyRollups(deps, h.ORG);
    await pass(25);
    expect(await fresh()).toEqual(NOBODY);
    await pass(2);
    expect(await fresh()).toEqual({ orgs: 1, listings: 2 });
  });

  it("go back as far as a stay that is changed long after it was over", async () => {
    const [old] = await h.query<{ id: string }>(
      sql`select id from booking where arrival_date = '2026-05-01' and property_id = ${loft.propertyId}`,
    );
    await settle();
    await h.change(old!.id, {
      status: "modified",
      arrivalDate: "2026-05-01",
      departureDate: "2026-05-02",
    });
    await h.work();
    expect(await fresh()).toEqual(ONE);
    expect(await sold(loft, "2026-04-01", "2026-06-01")).toEqual(["2026-05-01"]);
    // the night has nothing to add to that
    await pass(1);
    expect((await nightlyRollups(deps, h.ORG)).orgs).toBe(1);
    expect(await sold(loft, "2026-04-01", "2026-06-01")).toEqual(["2026-05-01"]);
  });

  it("keep what an archived listing earned, and nothing ahead of it", async () => {
    h.use(studio);
    await h.direct("2026-12-10", "2026-12-12", { code: false });
    await settle();
    await h.query(
      sql`update property set archived_at = '2026-12-19T12:00:00Z' where id = ${studio.propertyId}`,
    );
    expect(await fresh()).toEqual(ONE);
    expect(await fresh()).toEqual(NOBODY);
    expect(await sold(studio, "2026-12-01", "2027-02-01")).toEqual(["2026-12-10", "2026-12-11"]);
    expect((await figures(studio, "2026-12-01", "2027-02-01")).at(-1)?.date).toBe("2026-12-18");
    await h.query(sql`update property set archived_at = null where id = ${studio.propertyId}`);
    expect(await fresh()).toEqual(ONE);
    expect((await figures(studio, "2027-01-01", "2027-02-01")).length).toBe(31);
  });

  it("two runs at the same moment come out as one", async () => {
    await Promise.all([nightlyRollups(deps, h.ORG), nightlyRollups(deps, h.ORG), fresh()]);
    expect(await sold(studio, "2026-12-01", "2027-02-01")).toEqual(["2026-12-10", "2026-12-11"]);
  });
});

describe("an owner statement and the report", () => {
  it("agree when the agreement began in the middle of the month", async () => {
    // booked by the previous owner's guests, and under the new agreement
    h.use(studio);
    await h.direct("2026-11-03", "2026-11-05", { code: false });
    const kept = await h.direct("2026-11-20", "2026-11-23", { code: false });
    await fresh();
    const owners = <T>(fn: (r: DrizzleOwnerRepository) => Promise<T>) =>
      h.run((tx) => fn(new DrizzleOwnerRepository(tx, h.ORG, h.crypto)));
    const { id: ownerId } = await owners((r) =>
      r.createOwner({
        type: "individual",
        name: "Rui Alves",
        email: null,
        phone: null,
        address: {},
        taxId: null,
        locale: "en",
        notes: null,
      }),
    );
    const { agreementKey } = await owners((r) =>
      r.saveAgreement({
        ownerId,
        propertyId: studio.propertyId,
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
        effectiveFrom: "2026-11-16",
        effectiveTo: null,
        createdBy: h.MANAGER,
      }),
    );
    const paying = {
      ...deps,
      payouts: {
        kind: "fake",
        createTransfer: async () => ({ providerRef: "", state: "paid" as const }),
        getTransfer: async () => ({ providerRef: "", state: "paid" as const }),
      },
    };
    const period = { from: "2026-11-01", to: "2026-12-01" };
    const { id } = (await generateStatement(paying, h.ORG, agreementKey, period))!;
    await owners((r) => r.approve(id, h.MANAGER));
    await sendStatement(paying, h.ORG, id);
    expect(await reconcileStatements(deps, h.ORG)).toEqual({
      checked: 1,
      mismatches: 0,
      changed: 0,
    });

    // the guest left a day early after all: news until the next statement, not an alarm
    await h.change(kept, {
      status: "modified",
      arrivalDate: "2026-11-20",
      departureDate: "2026-11-22",
    });
    await h.work();
    await fresh();
    expect(await reconcileStatements(deps, h.ORG)).toEqual({
      checked: 1,
      mismatches: 0,
      changed: 1,
    });
    const about = async () =>
      (await h.run((tx) => new DrizzleAnalyticsRepository(tx, h.ORG).alerts("open"))).filter(
        (a) => a.type === "statement_mismatch",
      );
    expect(await about()).toMatchObject([{ severity: "info", facts: { nextMinor: -10_000 } }]);

    // figures that differ from the stays themselves are an alarm
    await h.query(
      sql`update fact_room_night set room_revenue_minor = 1 where booking_id = ${kept} and date = '2026-11-20'`,
    );
    expect(await reconcileStatements(deps, h.ORG)).toMatchObject({ mismatches: 1, changed: 0 });
    expect(await about()).toMatchObject([{ severity: "critical" }]);
    // and it is over as soon as they are right again
    await nightlyRollups(deps, h.ORG);
    await generateStatement(paying, h.ORG, agreementKey, { from: "2026-12-01", to: "2027-01-01" });
    await computeAlerts(deps, h.ORG);
    expect(await about()).toEqual([]);
  });
});

describe("reports by e-mail", () => {
  it("arrive in the morning, and an address that takes no mail keeps nobody from theirs", async () => {
    const schedule = (name: string, recipients: string[]) =>
      h.run((tx) =>
        new DrizzleAnalyticsRepository(tx, h.ORG).saveSchedule({
          reportKey: "production_by_day",
          name,
          filters: {},
          recipients,
          cadence: "daily",
          format: "csv",
          createdBy: h.MANAGER,
        }),
      );
    refuses = "gone@example.com";
    await schedule("Days", ["gone@example.com", "ana@example.com"]);
    await schedule("Nobody left", ["gone@example.com"]);
    await schedule("More days", ["rui@example.com"]);
    // it is winter: Lisbon is on UTC
    h.clock.set("2026-12-21T06:59:00Z");
    expect(await sendScheduledReports(deps, h.ORG)).toBe(0);
    h.clock.set("2026-12-21T07:00:00Z");
    expect(await sendScheduledReports(deps, h.ORG)).toBe(2);
    expect(mails).toEqual([
      { to: "ana@example.com", name: "Days" },
      { to: "rui@example.com", name: "More days" },
    ]);
    // the one that reached nobody is tried again an hour later, the others are not sent twice
    refuses = "";
    h.clock.set("2026-12-21T08:00:00Z");
    expect(await sendScheduledReports(deps, h.ORG)).toBe(1);
    expect(mails.slice(2)).toEqual([{ to: "gone@example.com", name: "Nobody left" }]);
  });
});
