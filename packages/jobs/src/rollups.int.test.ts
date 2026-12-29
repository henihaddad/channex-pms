import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { createProperty, FakeClock, Id, ingestProperty, shiftDate, type Crypto } from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  DrizzleAnalyticsRepository,
  DrizzleOperationsRepository,
  DrizzleOwnerRepository,
  DrizzlePropertyRepository,
  DrizzleReservationRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  type DbHandle,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import {
  freshRollups,
  nightlyRollups,
  reconcileStatements,
  runReport,
  type AnalyticsDeps,
} from "./analytics.js";
import { recomputeAvailability } from "./availability.js";
import { combineListings } from "./combine.js";
import { moveStay } from "./moves.js";
import { generateStatement, sendStatement } from "./owners.js";

/**
 * The figures behind every report keep up by themselves (spec 11 §11.5): during the day the places
 * where something happened, every night all of them, and whatever a night left out.
 */
let handle: DbHandle;
const ORG = Id.next();
const clock = new FakeClock("2026-12-20T09:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const log = createLogger({ level: "silent", service: "test" });
const fake = new FakeProvider({ seed: 5, rules: [] });
fake.nowSource = () => clock.now().toString();

interface Place {
  id: string;
  roomTypeId: string;
  ratePlanId: string;
}
let loft: Place;
let studio: Place;
let deps: AnalyticsDeps;

const run = <T>(fn: Parameters<typeof asSystem<T>>[2]): Promise<T> => asSystem(handle.db, ORG, fn);
const query = (q: ReturnType<typeof sql>) => run((tx) => tx.execute(q));
const fresh = () => freshRollups(deps);
const NOBODY = { orgs: 0, places: 0 };
const ONE = { orgs: 1, places: 1 };
const BOTH = { orgs: 1, places: 2 };

const figures = async (at: Place, from: string, to: string) =>
  (
    await run((tx) =>
      new DrizzleAnalyticsRepository(tx, ORG).daily({ from, to, propertyIds: [at.id] }),
    )
  ).map((d) => ({ date: d.date, sold: d.roomsSold, available: d.roomsAvailable }));
const sold = async (at: Place, from: string, to: string) =>
  (await figures(at, from, to)).filter((d) => d.sold > 0).map((d) => d.date);

/** Whatever Channex has for the place comes in, as the worker does it. */
const arrive = (at: Place) =>
  ingestProperty(
    {
      provider: fake,
      repo: new BookingRepositoryPerCall(handle.db, ORG, crypto),
      clock,
      orgId: ORG,
      log,
    },
    at.id,
    { dedupeKey: `t:${Id.next()}`, requestId: "t" },
  );
/** A stay with 100 euros a night, and its number at the channel. */
async function stay(at: Place, arrivalDate: string, departureDate: string): Promise<string> {
  const days: Record<string, number> = {};
  for (let d = arrivalDate; d < departureDate; d = shiftDate(d, 1)) days[d] = 10_000;
  const { bookingId } = fake.emitBooking({
    propertyId: at.id,
    roomTypeId: at.roomTypeId,
    ratePlanId: at.ratePlanId,
    arrivalDate,
    departureDate,
    days,
  });
  await arrive(at);
  return bookingId;
}

/** Hours go by: whatever is written down in the database becomes that much older. */
async function pass(hours: number): Promise<void> {
  for (const [table, column] of [
    ["agg_daily_kpi", "computed_at"],
    ["booking", "updated_at"],
    ["stay_state", "updated_at"],
    ["folio_line", "created_at"],
    ["unit_block", "updated_at"],
    ["room_type", "updated_at"],
  ] as const)
    await query(
      sql`update ${sql.raw(table)} set ${sql.raw(column)} = ${sql.raw(column)} - make_interval(hours => ${hours}) where org_id = ${ORG}`,
    );
}

/** An hour after the last thing that happened the figures are worked out, and then there is nothing to do. */
async function settle(): Promise<void> {
  await pass(1);
  await fresh();
  expect(await fresh()).toEqual(NOBODY);
}

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-fresh", country: "PT", defaultCurrency: "EUR" }),
  );
  const place = async (title: string, countOfRooms: number): Promise<Place> => {
    const made = await run((tx) =>
      createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, ORG),
          clock,
          orgId: ORG,
          horizonDays: 60,
          webhookCredentials: async () => ({ token: `tok-${title}`, secretSealed: "s:x" }),
        },
        {
          title,
          kind: "multi_unit",
          currency: "EUR",
          timezone: "Europe/Lisbon",
          roomTypes: [{ title: "Flat", countOfRooms, occAdults: 2, occChildren: 0 }],
          ratePlans: [{ title: "Standard", baseRateMinor: 10_000 }],
        },
      ),
    );
    if (!made.ok) throw made.error;
    return {
      id: made.value.property.id,
      roomTypeId: made.value.roomTypes[0]!.id,
      ratePlanId: made.value.ratePlans[0]!.id,
    };
  };
  loft = await place("Loft", 2);
  studio = await place("Studio", 1);
  // the database has a clock of its own
  await query(sql`update property set state = 'live', created_at = '2026-11-20T10:00:00Z'`);
  deps = { db: handle.db, clock, crypto, log, mailer: { send: async () => undefined } };
});
afterAll(() => handle.close());

describe("figures that keep up by themselves", () => {
  it("begin with every place, and with the first stay there is", async () => {
    await stay(loft, "2026-05-01", "2026-05-03");
    await stay(loft, "2026-12-22", "2026-12-24");
    expect(await fresh()).toEqual(BOTH);
    expect(await sold(loft, "2026-01-01", "2027-02-01")).toEqual([
      "2026-05-01",
      "2026-05-02",
      "2026-12-22",
      "2026-12-23",
    ]);
    // a place that was added in November was no empty home in the spring
    const [firstOfLoft] = await figures(loft, "2026-01-01", "2027-02-01");
    const [firstOfStudio] = await figures(studio, "2026-01-01", "2027-02-01");
    expect([firstOfLoft?.date, firstOfStudio?.date]).toEqual(["2026-05-01", "2026-11-20"]);
  });

  it("follow whatever happens, at the place where it happens", async () => {
    await settle();
    const channexId = await stay(loft, "2026-12-28", "2026-12-30");
    expect(await fresh()).toEqual(ONE);
    expect(await sold(loft, "2026-12-25", "2027-02-01")).toEqual(["2026-12-28", "2026-12-29"]);

    const [room] = await run((tx) =>
      rawRows<{ id: string; booking: string }>(
        tx,
        sql`select br.id, b.id as booking from booking_room br join booking b on b.id = br.booking_id where b.channex_booking_id = ${channexId}`,
      ),
    );
    const folio = Id.next();
    await query(
      sql`insert into folio (id, org_id, property_id, booking_id, currency) values (${folio}, ${ORG}, ${loft.id}, ${room!.booking}, 'EUR')`,
    );
    const block = Id.next();
    const ops = <T>(fn: (r: DrizzleOperationsRepository) => Promise<T>) =>
      run((tx) => fn(new DrizzleOperationsRepository(tx, ORG)));
    const closed = async () =>
      (await figures(loft, "2026-12-18", "2026-12-23"))
        .filter((d) => d.available === 1)
        .map((d) => d.date);

    const happens: Array<[string, () => Promise<unknown>, string[]]> = [
      [
        "nobody showed up",
        () =>
          run((tx) =>
            new DrizzleReservationRepository(tx, ORG, crypto).setStayState(
              room!.id,
              "no_show",
              "test",
            ),
          ),
        [],
      ],
      [
        "something is charged",
        () =>
          query(sql`insert into folio_line (id, org_id, folio_id, date, kind, description, amount_minor)
            values (${Id.next()}, ${ORG}, ${folio}, '2026-12-28', 'extra', 'Late check-out', 2500)`),
        [],
      ],
      [
        "a room is closed",
        () =>
          ops((r) =>
            r.insertBlock({
              id: block,
              propertyId: loft.id,
              roomTypeId: loft.roomTypeId,
              unitId: null,
              dateFrom: "2026-12-19",
              dateTo: "2026-12-22",
              reason: "maintenance",
              reducesAvailability: true,
            }),
          ),
        ["2026-12-19", "2026-12-20", "2026-12-21"],
      ],
      ["and open again", () => ops((r) => r.cancelBlock(block)), []],
      [
        "and closed after all",
        () => ops((r) => r.reopenBlock(block)),
        ["2026-12-19", "2026-12-20", "2026-12-21"],
      ],
      [
        "the repair is done early",
        () => ops((r) => r.endBlock(block, "2026-12-20")),
        ["2026-12-19"],
      ],
      [
        "there is one more room",
        () =>
          query(
            sql`update room_type set count_of_rooms = 3, updated_at = now() where id = ${loft.roomTypeId}`,
          ),
        [],
      ],
    ];
    for (const [what, so, nights] of happens) {
      await settle();
      await so();
      expect(await fresh(), what).toEqual(ONE);
      expect(await closed(), what).toEqual(nights);
    }
    expect(await sold(loft, "2026-12-25", "2027-02-01")).toEqual([]);
    const [day] = await run((tx) =>
      new DrizzleAnalyticsRepository(tx, ORG).daily({
        from: "2026-12-28",
        to: "2026-12-29",
        propertyIds: [loft.id],
      }),
    );
    expect(day).toMatchObject({ roomsAvailable: 3, noShows: 1, totalRevenueMinor: 2500 });
  });

  it("follow a guest who is moved, where they are and where they were", async () => {
    await settle();
    // in the house since last night, and moved for the rest of the stay
    const channexId = await stay(loft, "2026-12-19", "2026-12-22");
    await settle();
    const moved = await run(async (tx) => {
      const [b] = await rawRows<{ id: string }>(
        tx,
        sql`select id from booking where channex_booking_id = ${channexId}`,
      );
      return moveStay({ db: handle.db, clock, crypto, log }, tx, ORG, {
        bookingId: b!.id,
        roomTypeId: studio.roomTypeId,
        by: null,
      });
    });
    expect(moved.ok).toBe(true);
    expect(await fresh()).toEqual(BOTH);
    expect(await sold(loft, "2026-12-18", "2026-12-22")).toEqual(["2026-12-19"]);
    expect(await sold(studio, "2026-12-18", "2026-12-22")).toEqual(["2026-12-20", "2026-12-21"]);
  });

  it("follow what a listing with the same rooms sells", async () => {
    const same = (units: number) =>
      run((tx) =>
        combineListings({ clock }, tx, ORG, {
          wholeId: studio.roomTypeId,
          parts: units > 0 ? [{ partId: loft.roomTypeId, units }] : [],
          by: null,
        }),
      );
    const free = async () =>
      (await figures(studio, "2027-01-10", "2027-01-14"))
        .filter((d) => d.available > 0)
        .map((d) => d.date);
    await settle();
    await same(3);
    expect(await fresh()).toEqual(BOTH);
    await settle();
    await stay(loft, "2027-01-11", "2027-01-13");
    await run((tx) =>
      recomputeAvailability(
        tx,
        ORG,
        loft.roomTypeId,
        "2027-01-11",
        "2027-01-13",
        clock.now().epochMilliseconds,
        "booking",
      ),
    );
    expect(await fresh()).toEqual(BOTH);
    expect(await free()).toEqual(["2027-01-10", "2027-01-13"]);
    await settle();
    await same(0);
    expect(await fresh()).toEqual(BOTH);
    expect(await free()).toHaveLength(4);
  });

  it("make up for a night on which the worker did not run", async () => {
    await pass(1);
    await nightlyRollups(deps, ORG);
    await pass(25);
    expect(await fresh()).toEqual(NOBODY);
    await pass(2);
    expect(await fresh()).toEqual(BOTH);
  });

  it("go back as far as a stay that is changed long after it was over", async () => {
    const old = fake.ledger.emitted.find((b) => b.arrivalDate === "2026-05-01")!;
    await settle();
    fake.modifyBooking(old.bookingId, {
      departureDate: "2026-05-02",
      days: { "2026-05-01": 10_000 },
    });
    await arrive(loft);
    expect(await fresh()).toEqual(ONE);
    expect(await sold(loft, "2026-04-01", "2026-06-01")).toEqual(["2026-05-01"]);
    // the night has nothing to add to that
    await pass(1);
    expect((await nightlyRollups(deps, ORG)).orgs).toBe(1);
    expect(await sold(loft, "2026-04-01", "2026-06-01")).toEqual(["2026-05-01"]);
  });

  it("keep what an archived place earned, and nothing ahead of it", async () => {
    await stay(studio, "2026-12-10", "2026-12-12");
    await settle();
    await query(
      sql`update property set archived_at = '2026-12-19T12:00:00Z' where id = ${studio.id}`,
    );
    expect(await fresh()).toEqual(ONE);
    expect(await fresh()).toEqual(NOBODY);
    expect(await sold(studio, "2026-12-01", "2027-02-01")).toEqual(["2026-12-10", "2026-12-11"]);
    expect((await figures(studio, "2026-12-01", "2027-02-01")).at(-1)?.date).toBe("2026-12-18");
    await query(sql`update property set archived_at = null where id = ${studio.id}`);
    expect(await fresh()).toEqual(ONE);
    expect(await figures(studio, "2027-01-01", "2027-02-01")).toHaveLength(31);
  });

  it("two runs at the same moment come out as one", async () => {
    await Promise.all([nightlyRollups(deps, ORG), nightlyRollups(deps, ORG), fresh()]);
    expect(await sold(studio, "2026-12-01", "2027-02-01")).toEqual([
      "2026-12-10",
      "2026-12-11",
      "2026-12-20",
      "2026-12-21",
    ]);
  });
});

describe("an owner statement and the figures", () => {
  it("a stay that changes after the statement went out is news while the next one puts it right", async () => {
    const STAFF = Id.next();
    const owners = <T>(fn: (r: DrizzleOwnerRepository) => Promise<T>) =>
      run((tx) => fn(new DrizzleOwnerRepository(tx, ORG, crypto)));
    const paying = {
      ...deps,
      payouts: {
        kind: "fake" as const,
        createTransfer: async () => ({ providerRef: "", state: "paid" as const }),
        getTransfer: async () => ({ providerRef: "", state: "paid" as const }),
      },
    };
    const { id: ownerId } = await owners((r) =>
      r.createOwner({
        type: "individual",
        name: "Ana Owner",
        email: "ana@example.com",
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
        propertyId: studio.id,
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
        createdBy: STAFF,
      }),
    );
    const draft = async (from: string, to: string) =>
      (await generateStatement(paying, ORG, agreementKey, { from, to }))!.id;
    const december = () => draft("2026-12-01", "2027-01-01");
    const send = async (id: string) => {
      await owners((r) => r.approve(id, STAFF));
      await sendStatement(paying, ORG, id);
    };
    const check = () => reconcileStatements(deps, ORG);
    const told = async () => {
      const alerts = await run((tx) => new DrizzleAnalyticsRepository(tx, ORG).alerts("open"));
      const register = await run((tx) =>
        runReport(tx, ORG, { crypto, clock }, "owner_statement_register", {
          from: "2026-11-01",
          to: "2026-12-01",
        }),
      );
      const about = alerts.filter((a) => a.type === "statement_mismatch");
      return [about.map((a) => [a.severity, a.params?.["nextMinor"]]), register.rows[0]!.at(-1)];
    };

    // the first of them was there before the owner's agreement, so it is on no statement
    await stay(studio, "2026-11-10", "2026-11-12");
    const kept = await stay(studio, "2026-11-20", "2026-11-23");
    const leaves = async (departureDate: string) => {
      const days: Record<string, number> = {};
      for (let d = "2026-11-20"; d < departureDate; d = shiftDate(d, 1)) days[d] = 10_000;
      fake.modifyBooking(kept, { departureDate, days });
      await arrive(studio);
      await nightlyRollups(deps, ORG);
    };
    await nightlyRollups(deps, ORG);
    await send(await draft("2026-11-01", "2026-12-01"));
    expect(await check()).toEqual({ checked: 1, mismatches: 0, changed: 0 });
    expect(await told()).toEqual([[], { word: "yes" }]);

    await leaves("2026-11-22");
    expect(await check()).toEqual({ checked: 1, mismatches: 0, changed: 1 });
    expect(await told()).toEqual([[["info", -10_000]], { word: "next_statement" }]);
    // without another statement to come nobody would put it right
    const ends = (day: string | null) =>
      query(
        sql`update owner_agreement set effective_to = ${day} where agreement_key = ${agreementKey}`,
      );
    await ends("2026-12-01");
    expect(await check()).toEqual({ checked: 1, mismatches: 1, changed: 0 });
    expect(await told()).toEqual([[["critical", undefined]], { word: "no" }]);
    await ends(null);

    // a draft carries it, and is written anew when the stay changes once more
    const next = await december();
    expect(await check()).toEqual({ checked: 1, mismatches: 0, changed: 0 });
    await leaves("2026-11-21");
    expect(await check()).toEqual({ checked: 1, mismatches: 0, changed: 1 });
    expect(await december()).toBe(next);
    expect(await check()).toEqual({ checked: 1, mismatches: 0, changed: 0 });
    await send(next);
    // a night is put right once: one that comes back after that is an alarm
    await leaves("2026-11-22");
    expect(await check()).toEqual({ checked: 2, mismatches: 1, changed: 0 });
  });
});
