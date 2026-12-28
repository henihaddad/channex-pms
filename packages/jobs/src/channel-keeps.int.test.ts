import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Id, type AgreementTerms } from "@pms/core";
import { DrizzleOwnerRepository, sql } from "@pms/db";
import { rollup } from "./analytics.js";
import { nightsOf, openTestHouse, type TestHouse } from "./house.fixtures.js";
import { generateStatement } from "./owners.js";

/**
 * What a channel reports beside the price of the nights (docs: Bookings Collection): its commission,
 * the tax it withheld out of the price, and the guest's cleaning fee. They reach the owner's statement
 * and the reports, once and to the cent.
 */
let house: TestHouse;
beforeAll(async () => {
  house = await openTestHouse("o-channel-keeps");
  house.clock.set("2026-10-20T09:00:00Z");
});
afterAll(() => house.close());

async function statementOf(cleaningFees: AgreementTerms["cleaningFees"]) {
  await house.newListing();
  house.fake.emitBooking({
    ...house.at,
    arrivalDate: "2026-10-05",
    departureDate: "2026-10-07",
    days: nightsOf("2026-10-05", "2026-10-07", 10_000),
    otaName: "Booking.com",
    otaCommission: 3_000,
    taxes: [
      { name: "Withholding tax", amount: 600, isInclusive: true, withheldByOta: true },
      // on top of the price, and none of the owner's business: the channel pays it itself
      { name: "City tax", amount: 900, isInclusive: false, withheldByOta: true },
      { name: "VAT", amount: 1_100, isInclusive: true },
    ],
    services: [
      { name: "Cleaning fee", amount: 5_000, isInclusive: false },
      { name: "Breakfast", amount: 2_000, isInclusive: false },
    ],
  });
  await house.ingest();
  const owners = <T>(fn: (r: DrizzleOwnerRepository) => Promise<T>) =>
    house.run((tx) => fn(new DrizzleOwnerRepository(tx, house.ORG, house.crypto)));
  const { propertyId } = house.at;
  const owner = await owners((r) =>
    r.createOwner({
      type: "individual",
      name: "Rui",
      email: `rui-${Id.next()}@example.com`,
      phone: null,
      address: {},
      taxId: null,
      locale: "en",
      notes: null,
    }),
  );
  const { agreementKey } = await owners((r) =>
    r.saveAgreement({
      ownerId: owner.id,
      propertyId,
      unitIds: null,
      model: { kind: "commission_pct", rateBps: 2_000 },
      commissionBasis: "gross",
      deductibles: {},
      cleaningFees,
      ownerStays: { kind: "free" },
      ownerStayAllowanceNights: null,
      payout: { frequency: "monthly", dayOfMonth: 5, minimumMinor: 0, holdBackBps: 0 },
      vat: { onFee: false, rateBps: 0 },
      currency: "EUR",
      effectiveFrom: "2026-01-01",
      effectiveTo: null,
      createdBy: house.MANAGER,
    }),
  );
  const paying = {
    ...house.deps(),
    db: house.handle.db,
    log: house.log,
    mailer: { send: async () => undefined },
    payouts: {
      kind: "fake",
      createTransfer: async () => ({ providerRef: "", state: "paid" as const }),
      getTransfer: async () => ({ providerRef: "", state: "paid" as const }),
    },
  };
  const made = await generateStatement(paying, house.ORG, agreementKey, {
    from: "2026-10-01",
    to: "2026-11-01",
  });
  const lines = await house.query<{ kind: string; minor: string }>(
    sql`select kind, sum(amount_minor)::text as minor from owner_statement_line where statement_id = ${made!.id} group by kind`,
  );
  return {
    netDue: made!.netDue,
    ...Object.fromEntries(lines.map((l) => [l.kind, Number(l.minor)])),
  };
}

describe("what a channel keeps of a stay", () => {
  it("is taken off the owner's statement as it was reported", async () => {
    expect(await statementOf({ kind: "kept" })).toEqual({
      booking_revenue: 20_000,
      ota_commission: -3_000,
      withheld_tax: -600,
      management_fee: -4_000,
      netDue: 12_400,
    });
  });

  it("leaves the guest's cleaning fee to the owner where that was agreed", async () => {
    expect(await statementOf({ kind: "split", ownerBps: 4_000 })).toMatchObject({
      withheld_tax: -600,
      cleaning: 2_000,
      netDue: 14_400,
    });
  });

  it("is in the reports to the cent", async () => {
    await rollup(
      { ...house.deps(), db: house.handle.db, log: house.log, mailer: { send: async () => {} } },
      house.ORG,
      "2026-10-01",
      "2026-10-31",
    );
    const [total] = await house.query<{ withheld: string; commission: string; revenue: string }>(
      sql`select sum(withheld_tax_minor)::text as withheld, sum(commission_minor)::text as commission,
            sum(room_revenue_minor)::text as revenue
          from agg_daily_kpi where property_id = ${house.at.propertyId}`,
    );
    expect(total).toEqual({ withheld: "600", commission: "3000", revenue: "20000" });
  });
});
