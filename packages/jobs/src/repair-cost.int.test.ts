import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProperty, FakeClock, Id, type AgreementTerms, type Crypto } from "@pms/core";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  DrizzleOperationsRepository,
  DrizzleOwnerRepository,
  DrizzlePropertyRepository,
  DrizzleRepairRepository,
  schema,
  sql,
  withoutTenant,
  type DbHandle,
  type ExpenseRow,
} from "@pms/db";
import { followRepairCost, type RepairCharge } from "./owners.js";

/**
 * What a repair costs its owner (spec 08 §8.8, spec 17 EXP-1): one expense per repair, waiting for
 * a yes, that follows what is written on the repair until somebody has given that yes.
 */
let handle: DbHandle;
const ORG = Id.next();
const MANAGER = Id.next();
const clock = new FakeClock("2026-05-03T09:00:00Z");
const crypto: Crypto = {
  randomToken: () => "t",
  sha256Hex: (x) => x,
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
/** One place whose owner pays for repairs, one whose owner does not, one without an owner. */
let pays: string;
let spared: string;
let ours: string;

const on = <T>(fn: (r: DrizzleOwnerRepository) => Promise<T>) =>
  asSystem(handle.db, ORG, (tx) => fn(new DrizzleOwnerRepository(tx, ORG, crypto)));
const change = (
  id: string,
  to: Parameters<DrizzleRepairRepository["change"]>[1],
): Promise<RepairCharge> =>
  asSystem(handle.db, ORG, async (tx) => {
    await new DrizzleRepairRepository(tx, ORG).change(id, to);
    return followRepairCost(tx, ORG, crypto, id, MANAGER);
  });
const report = async (propertyId: string, description: string): Promise<string> => {
  const id = Id.next();
  await asSystem(handle.db, ORG, (tx) =>
    new DrizzleOperationsRepository(tx, ORG).insertIssue({
      id,
      propertyId,
      unitId: null,
      reportedBy: MANAGER,
      reportedVia: "staff",
      severity: "normal",
      category: "general",
      description,
    }),
  );
  return id;
};
const expensesOf = async (issueId: string): Promise<ExpenseRow[]> => {
  const all = await on((r) => r.listExpenses());
  const ids = await asSystem(handle.db, ORG, (tx) =>
    tx
      .select({ id: schema.ownerExpense.id })
      .from(schema.ownerExpense)
      .where(sql`maintenance_issue_id = ${issueId}`),
  );
  return all.filter((e) => ids.some((i) => i.id === e.id));
};

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-rep", country: "PT", defaultCurrency: "EUR" });
    await tx
      .insert(schema.user)
      .values({ id: MANAGER, email: "m@example.com", name: "M", passwordHash: "x" });
  });
  const place = async (title: string): Promise<string> => {
    const r = await asSystem(handle.db, ORG, (tx) =>
      createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, ORG),
          clock,
          orgId: ORG,
          horizonDays: 30,
          webhookCredentials: async () => ({ token: `tok-${title}`, secretSealed: "s:x" }),
        },
        { title, kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
      ),
    );
    if (!r.ok) throw r.error;
    return r.value.property.id;
  };
  pays = await place("Pays");
  spared = await place("Spared");
  ours = await place("Ours");
  const { id: ownerId } = await on((r) =>
    r.createOwner({
      type: "individual",
      name: "João",
      email: null,
      phone: null,
      address: {},
      taxId: null,
      locale: "pt",
      notes: null,
    }),
  );
  const terms = (
    propertyId: string,
    maintenance: AgreementTerms["deductibles"]["maintenance"] & object,
  ) => ({
    ownerId,
    propertyId,
    unitIds: null,
    model: { kind: "commission_pct" as const, rateBps: 2000 },
    commissionBasis: "gross" as const,
    deductibles: { maintenance },
    cleaningFees: { kind: "kept" as const },
    ownerStays: { kind: "free" as const },
    ownerStayAllowanceNights: null,
    payout: { frequency: "monthly" as const, dayOfMonth: 5, minimumMinor: 0, holdBackBps: 0 },
    vat: { onFee: false, rateBps: 0 },
    currency: "EUR",
    effectiveFrom: "2020-01-01",
    effectiveTo: null,
    createdBy: MANAGER,
  });
  await on((r) => r.saveAgreement(terms(pays, { kind: "at_cost" })));
  await on((r) => r.saveAgreement(terms(spared, { kind: "absorbed" })));
});
afterAll(() => handle.close());

describe("a repair the owner pays for", () => {
  it("asks once it is fixed, in the words of what was done", async () => {
    const id = await report(pays, "The boiler shows E9");
    // a cost written while it is still broken asks nobody yet
    expect(await change(id, { costMinor: 8000, rebillToOwner: true })).toBe("none");
    expect(await expensesOf(id)).toEqual([]);

    expect(
      await change(id, { state: "closed", outcome: "New ignition", vendor: "Gás & Filhos" }),
    ).toBe("submitted");
    const [e, ...more] = await expensesOf(id);
    expect(more).toEqual([]);
    expect(e).toMatchObject({
      propertyId: pays,
      category: "maintenance",
      amountMinor: 8000,
      description: "New ignition",
      vendor: "Gás & Filhos",
      state: "submitted",
    });
  });

  it("follows the repair for as long as nobody has said yes", async () => {
    const id = await report(pays, "A tile came off");
    await change(id, { state: "closed", costMinor: 3000, rebillToOwner: true });
    // the bill was higher, and there is a name on it
    expect(await change(id, { costMinor: 3550, vendor: "Azulejos" })).toBe("submitted");
    const [e, ...more] = await expensesOf(id);
    expect(more).toEqual([]);
    expect(e).toMatchObject({ amountMinor: 3550, vendor: "Azulejos", state: "submitted" });

    // broken again: nothing to pay until it is fixed
    expect(await change(id, { state: "open" })).toBe("none");
    expect(await expensesOf(id)).toEqual([]);
    expect(await change(id, { state: "closed" })).toBe("submitted");
    expect(await expensesOf(id)).toHaveLength(1);

    // the manager pays after all
    expect(await change(id, { rebillToOwner: false })).toBe("none");
    expect(await expensesOf(id)).toEqual([]);
  });

  it("is settled once somebody has said yes", async () => {
    const id = await report(pays, "Broken window");
    await change(id, { state: "closed", costMinor: 12000, rebillToOwner: true });
    const [e] = await expensesOf(id);
    await on((r) => r.approveExpense(e!.id, MANAGER, false));
    // opened and closed again: the owner is not asked twice for the same window
    expect(await change(id, { state: "open" })).toBe("settled");
    expect(await change(id, { state: "closed" })).toBe("settled");
    const after = await expensesOf(id);
    expect(after.map((x) => [x.state, x.amountMinor])).toEqual([["approved", 12000]]);
  });

  it("does not ask again for what was refused, only for another amount", async () => {
    const id = await report(pays, "New sofa");
    await change(id, { state: "closed", costMinor: 90000, rebillToOwner: true });
    const [e] = await expensesOf(id);
    await on((r) => r.rejectExpense(e!.id, MANAGER, "Too much"));
    expect(await change(id, { vendor: "Móveis" })).toBe("none");
    expect((await expensesOf(id)).map((x) => x.state)).toEqual(["rejected"]);
    expect(await change(id, { costMinor: 45000 })).toBe("submitted");
    expect((await expensesOf(id)).map((x) => [x.state, x.amountMinor]).sort()).toEqual([
      ["rejected", 90000],
      ["submitted", 45000],
    ]);
  });
});

describe("a repair the owner does not pay for", () => {
  it("asks nobody where the agreement leaves repairs to the manager, or where there is none", async () => {
    for (const place of [spared, ours]) {
      const id = await report(place, "Dripping tap");
      expect(await change(id, { state: "closed", costMinor: 4000, rebillToOwner: true })).toBe(
        "none",
      );
      expect(await expensesOf(id)).toEqual([]);
    }
  });

  it("asks nobody for a repair that cost nothing", async () => {
    const id = await report(pays, "Loose handle");
    expect(await change(id, { state: "closed", costMinor: 0, rebillToOwner: true })).toBe("none");
    expect(await change(id, { costMinor: null })).toBe("none");
    expect(await expensesOf(id)).toEqual([]);
  });
});
