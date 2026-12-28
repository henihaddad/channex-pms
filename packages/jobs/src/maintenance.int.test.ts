import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { byCharacter, FakePayoutProvider, Id, type RepairChange } from "@pms/core";
import {
  DrizzleMaintenanceRepository,
  DrizzleOperationsRepository,
  DrizzleOwnerHomesRepository,
  DrizzleOwnerRepository,
  rawRows,
  schema,
  sql,
} from "@pms/db";
import { openTestHouse, type Listing, type TestHouse } from "./house.fixtures.js";
import { updateRepair } from "./maintenance.js";
import { deliverNotice } from "./notifications.js";
import { generateStatement } from "./owners.js";

/**
 * Repairs (spec 08 §8.8): given to somebody who hears about it, done when nobody sleeps there, and
 * paid by the owner when their agreement says so. The house: a building with two flats, of which
 * Rita owns the first and pays for repairs, and Tomás the second and pays for none.
 */
let h: TestHouse;
let building: Listing & { units: string[] };
let rita: string;
const [JOAO, OLD, HELENA] = [Id.next(), Id.next(), Id.next()];
const TODAY = "2026-10-01";

const repairs = <T>(fn: (r: DrizzleMaintenanceRepository) => Promise<T>) =>
  h.run((tx) => fn(new DrizzleMaintenanceRepository(tx, h.ORG)));
const row = async (id: string, done = false) =>
  (await repairs((r) => r.list({ done, today: TODAY }))).find((r) => r.id === id);
const change = (
  id: string,
  c: RepairChange,
  by = { userId: h.MANAGER as string, onlyOwn: false },
) => h.run((tx) => updateRepair(h.deps(), tx, h.ORG, id, c, by));

async function report(unitId: string | null = building.units[0]!, what = "The tap drips") {
  const id = Id.next();
  await h.run((tx) =>
    new DrizzleOperationsRepository(tx, h.ORG).insertIssue({
      id,
      propertyId: building.propertyId,
      unitId,
      reportedVia: "staff",
      severity: "normal",
      category: "general",
      description: what,
    }),
  );
  return id;
}
const expenses = (id: string) =>
  h.query<{ id: string; amount: number; rebillable: boolean; state: string; date: string }>(
    sql`select id, amount_minor::float8 as amount, rebillable, state, date::text from owner_expense
        where maintenance_issue_id = ${id} order by created_at, id`,
  );
const judge = (id: string, how: "approve" | "reject") =>
  h.run((tx) => {
    const repo = new DrizzleOwnerRepository(tx, h.ORG, h.crypto);
    return how === "approve"
      ? repo.approveExpense(id, HELENA, false)
      : repo.rejectExpense(id, HELENA, "Too much");
  });

beforeAll(async () => {
  h = await openTestHouse("repairs");
  building = await h.newListing({ flats: 2 });
  await h.run(async (tx) => {
    for (const [id, name] of [
      [JOAO, "João"],
      [OLD, "Olga"],
      [HELENA, "Helena"],
    ] as const)
      await tx.insert(schema.user).values({
        id,
        email: `${name}@example.com`,
        name,
        passwordHash: "x",
        locale: id === JOAO ? "fr" : "en",
      });
    const grant = (subjectId: string, roleKey: string, revoked = false) =>
      tx.insert(schema.grant).values({
        id: Id.next(),
        orgId: h.ORG,
        subjectType: "user",
        subjectId,
        roleKey,
        scopeType: "organization",
        scopeId: h.ORG,
        ...(revoked ? { revokedAt: sql`now()` } : {}),
      });
    await grant(h.MANAGER, "org_owner");
    await grant(JOAO, "maintenance_tech");
    await grant(OLD, "maintenance_tech", true);
    await grant(HELENA, "finance");
    const owners = new DrizzleOwnerRepository(tx, h.ORG, h.crypto);
    const agree = async (name: string, unitId: string, kind: "at_cost" | "absorbed") => {
      const { id } = await owners.createOwner({
        type: "individual",
        name,
        email: null,
        phone: null,
        address: {},
        taxId: null,
        locale: "en",
        notes: null,
      });
      await owners.saveAgreement({
        ownerId: id,
        propertyId: building.propertyId,
        unitIds: [unitId],
        model: { kind: "commission_pct", rateBps: 2000 },
        commissionBasis: "gross",
        deductibles: { maintenance: { kind } },
        cleaningFees: { kind: "kept" },
        ownerStays: { kind: "free" },
        ownerStayAllowanceNights: 0,
        payout: { frequency: "monthly", dayOfMonth: 5, minimumMinor: 0, holdBackBps: 0 },
        vat: { onFee: false, rateBps: 0 },
        currency: "EUR",
        effectiveFrom: "2026-01-01",
        effectiveTo: null,
        createdBy: h.MANAGER,
      });
      return id;
    };
    rita = await agree("Rita", building.units[0]!, "at_cost");
    await agree("Tomás", building.units[1]!, "absorbed");
  });
});
afterAll(() => h.close());
beforeEach(() => h.work());

describe("who has a repair", () => {
  it("can be given to whoever repairs here now, and to nobody else", async () => {
    expect(await repairs((r) => r.people(h.clock.now().toString()))).toEqual([
      { id: JOAO, name: "João", technician: true },
      { id: h.MANAGER, name: "Ana", technician: false },
    ]);
    const id = await report();
    for (const assigneeId of [OLD, HELENA, Id.next()])
      expect(await change(id, { assigneeId })).toEqual({ ok: false, code: "person" });
    expect(await row(id)).toMatchObject({ state: "open", assigneeName: null });
  });

  it("tells whoever gets it, in their language, and nobody who takes it themselves", async () => {
    const id = await report();
    expect(await change(id, { assigneeId: JOAO })).toEqual({ ok: true, billed: false });
    expect(await row(id)).toMatchObject({ state: "assigned", assigneeName: "João" });
    const [notice, ...more] = (await h.work()).filter((e) => e.type === "notify.repair_given");
    expect(more).toEqual([]);
    const mails: Array<{ to: string; locale: string; params: Record<string, string> }> = [];
    await deliverNotice(
      {
        ...h.deps(),
        db: h.handle.db,
        log: h.log,
        mailer: { send: async (m) => void mails.push(m) },
      },
      notice!,
    );
    expect(mails).toMatchObject([
      {
        to: "João@example.com",
        locale: "fr",
        params: { what: "The tap drips", url: "https://pms.example/maintenance" },
      },
    ]);
    // the same again is no news, and neither is a repair one gives to oneself
    await change(id, { assigneeId: JOAO, vendor: "Silva Lda" });
    await change(id, { assigneeId: h.MANAGER });
    expect((await h.work()).filter((e) => e.type === "notify.repair_given")).toEqual([]);
  });

  it("shows and changes only their own for a technician", async () => {
    const [mine, other] = [await report(), await report()];
    await change(mine, { assigneeId: JOAO });
    const joao = { userId: JOAO as string, onlyOwn: true };
    expect(
      (await repairs((r) => r.list({ done: false, today: TODAY, assigneeId: JOAO }))).map(
        (r) => r.id,
      ),
    ).toContain(mine);
    expect(
      (await repairs((r) => r.list({ done: false, today: TODAY, assigneeId: JOAO }))).map(
        (r) => r.id,
      ),
    ).not.toContain(other);
    expect(await change(mine, { step: "in_progress" }, joao)).toMatchObject({ ok: true });
    expect(await change(other, { step: "closed" }, joao)).toEqual({ ok: false, code: "gone" });
    expect(await row(other)).toMatchObject({ state: "open" });
  });
});

describe("what it costs", () => {
  it("stays as it was typed, whatever else is changed later", async () => {
    const id = await report();
    await change(id, { costMinor: 8550, vendor: "Silva Lda" });
    await change(id, { step: "in_progress" });
    expect(await row(id)).toMatchObject({
      state: "in_progress",
      costMinor: 8550,
      vendor: "Silva Lda",
    });
  });

  it("goes to the owner once when it is done, and reaches their statement after approval", async () => {
    const id = await report();
    await change(id, { costMinor: 8550, rebillToOwner: true });
    expect(await expenses(id)).toEqual([]);
    expect(await change(id, { step: "closed" })).toEqual({ ok: true, billed: true });
    const [e] = await expenses(id);
    expect(e).toMatchObject({ amount: 8550, rebillable: true, state: "submitted" });
    expect(await row(id, true)).toMatchObject({
      bill: "submitted",
      owner: { name: "Rita", pays: true },
    });

    // whoever approves it has these numbers in front of them
    expect(await change(id, { costMinor: 100 })).toEqual({ ok: false, code: "billed" });
    expect(await change(id, { rebillToOwner: false })).toEqual({ ok: false, code: "billed" });
    // taken up again and done again is still one bill
    await change(id, { step: "in_progress" });
    expect(await change(id, { step: "closed" })).toEqual({ ok: true, billed: false });
    expect(await expenses(id)).toHaveLength(1);

    const told = async () =>
      (await h.run((tx) => new DrizzleOwnerHomesRepository(tx, h.ORG).issues(rita, JOAO))).find(
        (i) => i.id === id,
      )?.rebilled;
    await judge(e!.id, "approve");
    expect(await told()).toBe(false);
    const [agreement] = await h.query<{ key: string }>(
      sql`select agreement_key as key from owner_agreement where owner_id = ${rita}`,
    );
    const month = e!.date.slice(0, 7);
    const [y, m] = month.split("-").map(Number) as [number, number];
    const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
    const statement = await generateStatement(
      {
        ...h.deps(),
        db: h.handle.db,
        log: h.log,
        mailer: { send: async () => {} },
        payouts: new FakePayoutProvider(),
      },
      h.ORG,
      agreement!.key,
      { from: `${month}-01`, to: next },
    );
    expect(await row(id, true)).toMatchObject({ bill: "on_statement" });
    // "billed to you" is true once they have the statement, not while it is a draft here
    expect(await told()).toBe(false);
    await h.run((tx) =>
      tx.execute(sql`update owner_statement set state = 'sent' where id = ${statement!.id}`),
    );
    expect(await told()).toBe(true);
  });

  it("goes to them again after a refusal, with the numbers put right", async () => {
    const id = await report();
    await change(id, { step: "closed", costMinor: 9900, rebillToOwner: true });
    await judge((await expenses(id))[0]!.id, "reject");
    expect(await row(id, true)).toMatchObject({ bill: "rejected" });
    expect(await change(id, { costMinor: 6000 })).toEqual({ ok: true, billed: true });
    expect((await expenses(id)).map((e) => [e.amount, e.state])).toEqual([
      [9900, "rejected"],
      [6000, "submitted"],
    ]);
  });

  it("stays with the host where the agreement says so, and where nobody can tell whose it is", async () => {
    const tomass = await report(building.units[1]);
    expect(await row(tomass)).toMatchObject({ owner: { name: "Tomás", pays: false } });
    await change(tomass, { step: "closed", costMinor: 5000, rebillToOwner: true });
    expect(await expenses(tomass)).toMatchObject([{ rebillable: false }]);
    expect(await row(tomass, true)).toMatchObject({ bill: "kept" });
    // the roof belongs to both of them
    expect(await row(await report(null, "The roof leaks"))).toMatchObject({ owner: null });
  });

  it("is done on the day it was done, not on the day it was last changed", async () => {
    const id = await report();
    await change(id, { step: "closed" });
    const day = async () =>
      (
        await h.run((tx) =>
          rawRows<{ at: string | null }>(
            tx,
            sql`select closed_at::text as at from maintenance_issue where id = ${id}`,
          ),
        )
      )[0]!.at;
    const first = await day();
    expect(first).toMatch(/^2026-10-01/);
    const now = h.clock.now();
    h.clock.advance({ hours: 48 });
    await change(id, { costMinor: 1000 });
    h.clock.set(now);
    expect(await day()).toBe(first);
    await change(id, { step: "in_progress" });
    expect(await day()).toBeNull();
  });
});

describe("when somebody can go there", () => {
  it("knows who sleeps in that flat, and leaves out the one next door", async () => {
    h.use(building);
    const stay = async (from: string, to: string, unitId: string | null) => {
      const id = await h.direct(from, to, { code: false });
      await h.run((tx) =>
        tx.execute(
          sql`update booking_room set assigned_unit_id = ${unitId} where booking_id = ${id}`,
        ),
      );
    };
    await stay("2026-10-05", "2026-10-08", building.units[0]!);
    await stay("2026-10-06", "2026-10-09", building.units[1]!);
    const block = (reason: string, from: string, to: string) =>
      h.run((tx) =>
        new DrizzleOperationsRepository(tx, h.ORG).insertBlock({
          id: Id.next(),
          propertyId: building.propertyId,
          roomTypeId: building.roomTypeId,
          unitId: building.units[0]!,
          dateFrom: from,
          dateTo: to,
          reason,
          reducesAvailability: true,
          createdBy: h.MANAGER,
        }),
      );
    await block("owner_stay", "2026-10-10", "2026-10-12");
    await block("maintenance", "2026-10-15", "2026-10-16");
    const id = await report();
    const found = (await row(id))!.stays.map((s) => `${s.from} ${s.to}`).sort(byCharacter);
    expect(found).toEqual(["2026-10-05 2026-10-08", "2026-10-10 2026-10-12"]);
  });
});
