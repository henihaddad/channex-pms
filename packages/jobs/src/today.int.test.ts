import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  DEFAULT_SMART_PRICING,
  FakeClock,
  FakePaymentProvider,
  FakePayoutProvider,
  Id,
  ingestProperty,
  shiftDate,
  type AgreementTerms,
  type Crypto,
  type DomainEvent,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  drainOutbox,
  DrizzleAnalyticsRepository,
  DrizzleBillingRepository,
  DrizzleBookingEngineRepository,
  DrizzleIdentityRepository,
  DrizzleOwnerRepository,
  DrizzlePropertyRepository,
  DrizzleSmartPricingRepository,
  DrizzleTransactionRepository,
  loadDoubleBookings,
  rawRows,
  schema,
  sql,
  withoutTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { createHold, enableDirectChannel } from "./booking-engine.js";
import { expireHolds } from "./checkout.js";
import { watchDoubleBookings } from "./double-bookings.js";
import { generateDueStatements } from "./owners.js";
import { sendScheduledReports } from "./scheduled-reports.js";
import { acceptSuggestions, runSmartPricing } from "./smart-pricing.js";
import { deriveAvailability } from "./worker/availability-derive.js";

/**
 * The day it is (spec 11 §11.5), for an account with two homes in Lisbon and one in New York. In
 * the evening of 28 December over there it is the 29th in Lisbon and on the server: that night is
 * still for sale, still booked twice, and a code that ends today still counts.
 */
let handle: DbHandle;
const ORG = Id.next();
const USER = Id.next();
const clock = new FakeClock("2026-12-20T09:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const log = createLogger({ level: "silent", service: "test" });
const fake = new FakeProvider({ seed: 5, rules: [] });
fake.nowSource = () => clock.now().toString();
const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
const deps = () => ({
  db: handle.db,
  clock,
  crypto,
  log,
  mailer: { send: async () => undefined },
  payments: new FakePaymentProvider(),
  payouts: new FakePayoutProvider(),
});

/** 20:30 in New York, 01:30 in Lisbon. */
const EVENING = "2026-12-29T01:30:00Z";
const NEXT_MORNING = "2026-12-29T14:00:00Z";

interface Home {
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
}
let york: Home;
let lisbon: Home;

async function home(title: string, timezone: string): Promise<Home> {
  const made = await run((tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 60,
        webhookCredentials: async () => ({ token: `tok-${title}`, secretSealed: "s:x" }),
      },
      { title, kind: "single_unit", currency: "EUR", timezone },
    ),
  );
  if (!made.ok) throw made.error;
  return {
    propertyId: made.value.property.id,
    roomTypeId: made.value.roomTypes[0]!.id,
    ratePlanId: made.value.ratePlans[0]!.id,
  };
}

/** A channel sells a stay, and the worker does what it does with every booking. */
async function sold(at: Home, arrivalDate: string, departureDate: string): Promise<string> {
  const days: Record<string, number> = {};
  for (let d = arrivalDate; d < departureDate; d = shiftDate(d, 1)) days[d] = 10_000;
  const { bookingId } = fake.emitBooking({ ...at, arrivalDate, departureDate, days });
  await ingestProperty(
    {
      provider: fake,
      repo: new BookingRepositoryPerCall(handle.db, ORG, crypto),
      clock,
      orgId: ORG,
      log,
    },
    at.propertyId,
    { dedupeKey: `t:${Id.next()}`, requestId: "t" },
  );
  const events: DomainEvent[] = [];
  await withoutTenant(handle.db, (tx) =>
    drainOutbox(tx, { publish: async (e) => void events.push(e) }, 200),
  );
  for (const e of events)
    if (e.type === "booking.revision_applied")
      await deriveAvailability(handle.db, e, log, clock.now().epochMilliseconds);
  const [b] = await run((tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select id from booking where channex_booking_id = ${bookingId}`,
    ),
  );
  return b!.id;
}

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-today", country: "PT", defaultCurrency: "EUR" });
    await tx
      .insert(schema.user)
      .values({ id: USER, email: "ana@example.com", name: "Ana", passwordHash: "x", locale: "en" });
  });
  york = await home("Brooklyn Loft", "America/New_York");
  lisbon = await home("Alfama Loft", "Europe/Lisbon");
  await home("Chiado Flat", "Europe/Lisbon");
  await run((tx) => tx.update(schema.property).set({ state: "live" }));
});
beforeEach(() => clock.set(EVENING));
afterAll(() => handle.close());

describe("on an evening in New York", () => {
  it("tonight still gets a price, and a yes to it counts", async () => {
    await run((tx) =>
      new DrizzleSmartPricingRepository(tx, ORG).save(
        york,
        {
          ...DEFAULT_SMART_PRICING,
          mode: "suggest",
          baseMinor: 12_000,
          minMinor: 7_000,
          maxMinor: 40_000,
        },
        USER,
        clock.now().toString(),
      ),
    );
    await runSmartPricing(deps(), { orgId: ORG, propertyId: york.propertyId });
    const accepted = await run((tx) =>
      acceptSuggestions(tx, ORG, clock, { ratePlanIds: [york.ratePlanId], to: "2026-12-29" }, USER),
    );
    expect(accepted.nights).toBe(2);
    const nights = await run((tx) =>
      rawRows<{ date: string; smart: boolean }>(
        tx,
        sql`select date::text as date, source = 'smart_pricing' as smart from rate_day
            where rate_plan_id = ${york.ratePlanId} and date between '2026-12-27' and '2026-12-29' order by date`,
      ),
    );
    expect(nights).toEqual([
      { date: "2026-12-27", smart: false },
      { date: "2026-12-28", smart: true },
      { date: "2026-12-29", smart: true },
    ]);
  });

  it("a double booking of tonight stays open, the same one in Lisbon is over", async () => {
    clock.set("2026-12-27T12:00:00Z");
    for (const at of [york, lisbon]) {
      await sold(at, "2026-12-27", "2026-12-29");
      await sold(at, "2026-12-28", "2026-12-29");
    }
    const look = () =>
      run(async (tx) => {
        await watchDoubleBookings(tx, ORG, clock.now().epochMilliseconds, true);
        const alerts = (await new DrizzleAnalyticsRepository(tx, ORG).alerts("open"))
          .filter((a) => a.type === "double_booking")
          .map((a) => a.propertyId);
        const found = (await loadDoubleBookings(tx, clock.now().toString())).map(
          (d) => d.stays[0]!.propertyId,
        );
        return { alerts: alerts.sort(), found: found.sort() };
      });
    const both = [york.propertyId, lisbon.propertyId].sort();
    expect(await look()).toEqual({ alerts: both, found: both });

    clock.set(EVENING);
    expect(await look()).toEqual({ alerts: [york.propertyId], found: [york.propertyId] });

    clock.set(NEXT_MORNING);
    expect(await look()).toEqual({ alerts: [], found: [] });
  });

  it("a promo code counts until its last evening at the listing", async () => {
    await run(async (tx) => {
      for (const at of [york, lisbon])
        await enableDirectChannel(deps(), tx, ORG, at.propertyId, true);
      await new DrizzleBookingEngineRepository(tx, ORG, crypto).savePromo({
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
        createdBy: USER,
      });
    });
    const code = async (at: Home): Promise<string | null> => {
      const { quote } = await run((tx) =>
        createHold(deps(), tx, ORG, {
          ...at,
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
      // the home is free again for whoever asks next
      clock.advance({ minutes: 16 });
      await expireHolds(deps(), ORG);
      return quote.promoCode;
    };
    expect([await code(york), await code(lisbon)]).toEqual(["WINTER", null]);
    clock.set(NEXT_MORNING);
    expect(await code(york)).toBeNull();
  });

  it("money is received on the day it is there", async () => {
    for (const at of [york, lisbon]) {
      const stay = await sold(at, "2027-01-20", "2027-01-22");
      await run(async (tx) => {
        const billing = new DrizzleBillingRepository(tx, ORG);
        await billing.addPayment(await billing.ensureFolio(stay), {
          method: "cash",
          amountMinor: 5_000,
          receivedAt: EVENING,
        });
      });
    }
    const list = await run((tx) => new DrizzleTransactionRepository(tx, ORG, crypto).list({}));
    const received = list.rows.map((t) => [t.propertyTitle, t.date]);
    expect(Object.fromEntries(received)).toEqual({
      "Brooklyn Loft": "2026-12-28",
      "Alfama Loft": "2026-12-29",
    });
  });

  it("a list of the day is mailed at six where most homes are, or where the one it is about is", async () => {
    // half past midnight in Lisbon in the summer: neither the server nor New York is there yet
    clock.set("2027-06-30T23:30:00Z");
    await run(async (tx) => {
      await new DrizzleIdentityRepository(tx).createGrant({
        id: Id.next(),
        orgId: ORG,
        subjectType: "user",
        subjectId: USER,
        roleKey: "org_owner",
        customRoleId: null,
        scopeType: "organization",
        scopeId: ORG,
        overrides: null,
        expiresAt: null,
        createdBy: null,
      });
      for (const filters of [{}, { propertyId: york.propertyId }])
        await new DrizzleAnalyticsRepository(tx, ORG).saveSchedule({
          reportKey: "arrivals",
          name: "",
          filters,
          recipients: ["ana@example.com"],
          cadence: "daily",
          format: "csv",
          language: "en",
          createdBy: USER,
          createdAt: clock.now().toString(),
        });
    });
    const mailed = async (at: string): Promise<string[]> => {
      const files: string[] = [];
      clock.set(at);
      await sendScheduledReports(
        {
          ...deps(),
          appUrl: "https://pms.example",
          hosted: true,
          mailer: { send: async (m) => void files.push(m.params.filename ?? "") },
        },
        ORG,
      );
      return files;
    };
    expect(await mailed("2027-07-01T04:00:00Z")).toEqual([]);
    expect(await mailed("2027-07-01T05:00:00Z")).toEqual(["arrivals-2027-07-01"]);
    expect(await mailed("2027-07-01T09:00:00Z")).toEqual([]);
    expect(await mailed("2027-07-01T10:00:00Z")).toEqual(["arrivals-2027-07-01"]);
  });

  it("a month is over for an owner when it is over at their home", async () => {
    await run(async (tx) => {
      const repo = new DrizzleOwnerRepository(tx, ORG, crypto);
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
      for (const { propertyId } of [york, lisbon])
        await repo.saveAgreement({ ...terms, propertyId, createdBy: USER });
    });
    const december = async (): Promise<string[]> => {
      await generateDueStatements(deps(), ORG);
      return (
        await run((tx) =>
          new DrizzleOwnerRepository(tx, ORG, crypto).statements({ state: "draft" }),
        )
      )
        .filter((s) => s.periodFrom === "2026-12-01")
        .map((s) => s.propertyId)
        .sort();
    };
    // the first hours of January in Lisbon, the last ones of December in New York
    clock.set("2027-01-01T02:00:00Z");
    expect(await december()).toEqual([lisbon.propertyId]);
    clock.set("2027-01-01T06:00:00Z");
    expect(await december()).toEqual([york.propertyId, lisbon.propertyId].sort());
  });
});
