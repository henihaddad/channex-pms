import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SMART_PRICING, Id, type AgreementTerms } from "@pms/core";
import {
  DrizzleAnalyticsRepository,
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzleOwnerRepository,
  DrizzleSmartPricingRepository,
  sql,
} from "@pms/db";
import { runReport } from "./analytics.js";
import { createHold, enableDirectChannel, expireHolds } from "./booking-engine.js";
import { findDoubleBookings, watchDoubleBookings } from "./double-bookings.js";
import { openTestHouse, type Listing, type TestHouse } from "./house.fixtures.js";
import { transactions } from "./money-movements.js";
import { generateDueStatements } from "./owners.js";
import { runSmartPricing } from "./smart-pricing.js";

/**
 * The day it is (spec 11 §11.5), for an account with two homes in Lisbon and one in New York. In
 * the evening of 28 December over there it is the 29th in Lisbon and on the server: that night is
 * still for sale, still booked twice, and a code that ends today still counts.
 */
let h: TestHouse;
let york: Listing;
let lisbon: Listing;
const EVENING = "2026-12-29T01:30:00Z";
const NEXT_MORNING = "2026-12-29T14:00:00Z";

beforeAll(async () => {
  h = await openTestHouse("o-today");
  h.clock.set("2026-12-20T09:00:00Z");
  york = await h.newListing({ timezone: "America/New_York" });
  lisbon = await h.newListing();
  await h.newListing();
});
beforeEach(() => h.clock.set(EVENING));
afterAll(() => h.close());

describe("on an evening in New York", () => {
  it("tonight still gets a price", async () => {
    await h.run((tx) =>
      new DrizzleSmartPricingRepository(tx, h.ORG).save({
        ratePlanId: york.ratePlanId,
        propertyId: york.propertyId,
        settings: {
          ...DEFAULT_SMART_PRICING,
          mode: "automatic",
          baseMinor: 12_000,
          minMinor: 7_000,
          maxMinor: 40_000,
        },
        nowIso: h.clock.now().toString(),
      }),
    );
    await runSmartPricing(
      { db: h.handle.db, clock: h.clock, crypto: h.crypto, log: h.log },
      h.ORG,
      york.propertyId,
    );
    const nights = await h.query<{ date: string; source: string }>(
      sql`select date::text as date, source from rate_day where rate_plan_id = ${york.ratePlanId}
          and date between '2026-12-27' and '2026-12-29' order by date`,
    );
    expect(nights).toEqual([
      { date: "2026-12-27", source: "seed" },
      { date: "2026-12-28", source: "smart_pricing" },
      { date: "2026-12-29", source: "smart_pricing" },
    ]);
  });

  it("a double booking of tonight stays open, the same one in Lisbon is over", async () => {
    h.clock.set("2026-12-27T12:00:00Z");
    for (const home of [york, lisbon]) {
      h.use(home);
      await h.direct("2026-12-27", "2026-12-29", { code: false });
      await h.channel("2026-12-28", "2026-12-29");
    }
    const watch = () =>
      watchDoubleBookings({ db: h.handle.db, clock: h.clock, crypto: h.crypto, log: h.log }, h.ORG);
    const alerts = async () =>
      (await h.run((tx) => new DrizzleAnalyticsRepository(tx, h.ORG).alerts("open")))
        .filter((a) => a.type === "double_booking")
        .map((a) => a.propertyId);
    await watch();
    expect(new Set(await alerts())).toEqual(new Set([york.propertyId, lisbon.propertyId]));

    h.clock.set(EVENING);
    expect(await watch()).toEqual({ open: 1, told: 0 });
    expect(await alerts()).toEqual([york.propertyId]);
    const [left] = await h.run((tx) => findDoubleBookings(tx, h.ORG, h.crypto, h.clock));
    expect(left).toMatchObject({
      listingId: york.roomTypeId,
      today: "2026-12-28",
      timezone: "America/New_York",
      to: "2026-12-29",
    });

    h.clock.set(NEXT_MORNING);
    expect(await watch()).toEqual({ open: 0, told: 0 });
    expect(await alerts()).toEqual([]);
  });

  it("a promo code counts until its last evening at the listing", async () => {
    await h.run(async (tx) => {
      for (const home of [york, lisbon])
        await enableDirectChannel(h.deps(), tx, h.ORG, home.propertyId, true);
      await new DrizzleBookingEngineRepository(tx, h.ORG, h.crypto).savePromo({
        propertyId: null,
        code: "WINTER",
        kind: "percent",
        value: 10,
        validFrom: null,
        validTo: "2026-12-28",
        stayFrom: null,
        stayTo: null,
        minNights: null,
        maxUses: null,
        singleUse: false,
        active: true,
        createdBy: Id.next(),
      });
    });
    const code = async (home: Listing): Promise<string | null> => {
      const { quote } = await h.run((tx) =>
        createHold(h.deps(), tx, h.ORG, {
          ...home,
          arrivalDate: "2027-01-10",
          departureDate: "2027-01-12",
          adults: 2,
          children: 0,
          childAges: [],
          extras: [],
          promoCode: "WINTER",
          locale: "en",
        }),
      );
      // the room is free again for whoever asks next
      h.clock.advance({ minutes: 16 });
      await expireHolds({ ...h.deps(), db: h.handle.db, log: h.log } as never);
      return quote.promoCode;
    };
    expect([await code(york), await code(lisbon)]).toEqual(["WINTER", null]);
    h.clock.set(NEXT_MORNING);
    expect(await code(york)).toBeNull();
  });

  it("money is received on the day it is there, and a report starts from the day of most homes", async () => {
    for (const home of [york, lisbon]) {
      h.use(home);
      const stay = await h.direct("2027-01-20", "2027-01-22", { code: false });
      await h.run(async (tx) => {
        const billing = new DrizzleBillingRepository(tx, h.ORG);
        const folio = await billing.ensureFolio(stay);
        const id = await billing.addPayment(folio, { method: "cash", amountMinor: 5_000 });
        await tx.execute(sql`update payment set received_at = ${EVENING} where id = ${id}`);
      });
    }
    const rows = await h.run((tx) => transactions({ crypto: h.crypto }, tx, 10));
    const title = await h.query<{ id: string; title: string }>(sql`select id, title from property`);
    const at = (home: Listing) => title.find((p) => p.id === home.propertyId)!.title;
    expect(new Map(rows.map((r) => [r.propertyTitle, r.date]))).toEqual(
      new Map([
        [at(york), "2026-12-28"],
        [at(lisbon), "2026-12-29"],
      ]),
    );

    const report = (day: string | null) =>
      h.run((tx) =>
        runReport(tx, h.ORG, h, "pace_pickup", {
          from: "2026-12-01",
          to: "2027-02-01",
          date: day,
        }),
      );
    // two homes of three are in Lisbon, where it is the 29th
    expect((await report(null)).rows).toEqual((await report("2026-12-29")).rows);
  });

  it("a month is over for an owner when it is over at their home", async () => {
    const agreements = new Map<string, string>();
    await h.run(async (tx) => {
      const repo = new DrizzleOwnerRepository(tx, h.ORG, h.crypto);
      const owner = await repo.createOwner({
        type: "individual",
        name: "Rui",
        email: null,
        phone: null,
        address: {},
        taxId: null,
        locale: "en",
        notes: null,
      });
      const terms: Omit<AgreementTerms, "id" | "version" | "propertyId"> = {
        ownerId: owner.id,
        unitIds: null,
        model: { kind: "commission_pct", rateBps: 2000 },
        commissionBasis: "net_of_ota_commission",
        deductibles: {},
        cleaningFees: { kind: "kept" },
        ownerStays: { kind: "free" },
        ownerStayAllowanceNights: null,
        payout: { frequency: "monthly", dayOfMonth: 5, minimumMinor: 0, holdBackBps: 0 },
        vat: { onFee: false, rateBps: 0 },
        currency: "EUR",
        effectiveFrom: "2026-12-01",
        effectiveTo: null,
      };
      for (const home of [york, lisbon]) {
        const { agreementKey } = await repo.saveAgreement({
          ...terms,
          propertyId: home.propertyId,
          createdBy: h.MANAGER,
        });
        agreements.set(agreementKey, home.propertyId);
      }
    });
    const december = async (): Promise<string[]> =>
      (
        await h.run((tx) =>
          new DrizzleOwnerRepository(tx, h.ORG, h.crypto).statements({ state: "draft" }),
        )
      )
        .filter((s) => s.periodFrom === "2026-12-01")
        .map((s) => s.propertyId);
    const sweep = () =>
      generateDueStatements({ db: h.handle.db, ...h.deps(), log: h.log } as never, h.ORG);
    // the first hours of January in Lisbon, the last ones of December in New York
    h.clock.set("2027-01-01T02:00:00Z");
    await sweep();
    expect(await december()).toEqual([lisbon.propertyId]);
    h.clock.set("2027-01-01T06:00:00Z");
    await sweep();
    expect(new Set(await december())).toEqual(new Set([lisbon.propertyId, york.propertyId]));
  });
});
