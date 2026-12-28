import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProperty, FakeClock, Id, type Id as IdT } from "@pms/core";
import { sql } from "drizzle-orm";
import { createTestDb } from "../testing/index.js";
import type { DbHandle } from "../client.js";
import { rawRows, withoutTenant, withTenant, type Tx } from "../tenant.js";
import * as s from "../schema/index.js";
import { DrizzleOperationsRepository } from "./operations.js";
import { DrizzlePropertyRepository } from "./properties.js";
import { DrizzleRepairRepository } from "./repairs.js";
import { DrizzleTeamRepository } from "./team.js";

/** Repairs (spec 08 §8.8), and what becomes of somebody's work when they leave (spec 02 §2.6). */
let handle: DbHandle;
const ORG = Id.next();
const office = Id.next();
const tiago = Id.next();
const ana = Id.next();
const rita = Id.next();
const marta = Id.next();
let house: { id: IdT; rooms: IdT[] };
let loft: { id: IdT; rooms: IdT[] };

const as = <T>(id: string, fn: (tx: Tx) => Promise<T>) =>
  withTenant(handle.db, { orgId: ORG, actor: { type: "user", id } }, fn);
const repairs = <T>(fn: (r: DrizzleRepairRepository) => Promise<T>, id: string = office) =>
  as(id, (tx) => fn(new DrizzleRepairRepository(tx, ORG)));
const ops = <T>(fn: (r: DrizzleOperationsRepository) => Promise<T>) =>
  as(office, (tx) => fn(new DrizzleOperationsRepository(tx, ORG)));
const today = async (): Promise<string> => {
  const [d] = await as(office, (tx) =>
    rawRows<{ d: string }>(tx, sql`select (now() at time zone 'Europe/Lisbon')::date::text as d`),
  );
  return d!.d;
};
const plus = (iso: string, days: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

async function report(o: {
  at: { id: IdT };
  unitId: string | null;
  severity?: string;
  description?: string;
}): Promise<string> {
  const id = Id.next();
  await ops((r) =>
    r.insertIssue({
      id,
      propertyId: o.at.id,
      unitId: o.unitId,
      reportedBy: office,
      reportedVia: "staff",
      severity: o.severity ?? "normal",
      category: "general",
      description: o.description ?? "The shower drips",
    }),
  );
  return id;
}

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx.insert(s.organization).values({
      id: ORG,
      name: "Repairs",
      slug: `repairs-${ORG}`,
      country: "PT",
      defaultCurrency: "EUR",
    });
    for (const [id, name, role] of [
      [office, "Olga Office", "ops_coordinator"],
      [tiago, "Tiago Tools", "maintenance_tech"],
      [ana, "Ana Clean", "cleaner"],
      [rita, "Rita Runs", "property_manager"],
      [marta, "Marta Guests", "guest_relations"],
    ] as const) {
      await tx.insert(s.user).values({ id, email: `${name.split(" ")[0]}-${id}@t.example`, name });
      await tx.insert(s.orgMembership).values({ orgId: ORG, userId: id });
      await tx.insert(s.grant).values({
        id: Id.next(),
        orgId: ORG,
        subjectType: "user",
        subjectId: id,
        roleKey: role,
        scopeType: "organization",
        scopeId: ORG,
        createdBy: id,
      });
    }
  });
  const make = (title: string, rooms: number) =>
    as(office, async (tx) => {
      const r = await createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, ORG),
          clock: new FakeClock(new Date().toISOString().replace(/\.\d+Z$/, "Z")),
          orgId: ORG,
          horizonDays: 30,
          webhookCredentials: async () => ({ token: `t-${title}`, secretSealed: "s:x" }),
        },
        {
          title,
          currency: "EUR",
          timezone: "Europe/Lisbon",
          ...(rooms === 1
            ? { kind: "single_unit" as const }
            : {
                kind: "multi_unit" as const,
                roomTypes: [{ title: "Double", countOfRooms: rooms, occAdults: 2, occChildren: 0 }],
                ratePlans: [{ title: "Standard", baseRateMinor: 9000 }],
              }),
        },
      );
      if (!r.ok) throw r.error;
      const { id } = r.value.property;
      const units = await rawRows<{ id: IdT }>(
        tx,
        sql`select id from unit where property_id = ${id} order by name`,
      );
      return { id, rooms: units.map((u) => u.id) };
    });
  house = await make("Casa do Largo", 3);
  loft = await make("Alfama Loft", 1);
}, 120_000);
afterAll(async () => {
  await handle.close();
});

describe("repairs", () => {
  it("offers technicians first, then cleaners; a crew member only when they would see it", async () => {
    await ops(async (r) => {
      const crew = Id.next();
      await r.insertCrew({ id: crew, name: "Everybody" });
      for (const id of [ana, rita, marta]) await r.addCrewMember(crew, id, "cleaner");
    });
    const people = await repairs((r) => r.people());
    // Rita reads the repairs page, so she can be asked; Marta could not open a single one
    expect(people.map((p) => p.name)).toEqual(["Tiago Tools", "Ana Clean", "Rita Runs"]);
  });

  it("shows a person their own, with what matters at the door, and nobody else's", async () => {
    const id = await report({ at: house, unitId: house.rooms[0]!, severity: "urgent" });
    const later = await report({ at: loft, unitId: null, description: "The bell is silent" });
    await report({ at: house, unitId: null });
    for (const issue of [later, id])
      await repairs((r) => r.change(issue, { assigneeId: tiago, state: "assigned" }));
    const mine = await repairs((r) => r.of(tiago), tiago);
    expect(mine.map((m) => m.id)).toEqual([id, later]);
    expect(mine[0]).toMatchObject({ propertyTitle: "Casa do Largo", zone: "Europe/Lisbon" });
    // nobody can say who is in "the whole house", but there is only one home behind the other door
    expect(mine[0]!.stays).toEqual([]);
    expect(mine[1]!.stays).toEqual([]);
    expect(await repairs((r) => r.of(ana), ana)).toEqual([]);
  });

  it("keeps the cost and the words when only the person changes", async () => {
    const id = await report({ at: loft, unitId: loft.rooms[0]! });
    await repairs((r) =>
      r.change(id, { costMinor: 4500, vendor: "Canalizador Lda", outcome: "New washer" }),
    );
    await repairs((r) => r.change(id, { assigneeId: ana, state: "assigned" }));
    expect(await repairs((r) => r.hold(id))).toMatchObject({
      costMinor: 4500,
      vendor: "Canalizador Lda",
      outcome: "New washer",
      assigneeName: "Ana Clean",
      ownerPays: null,
    });
  });

  it("remembers when it was first fixed, and forgets it once it is open again", async () => {
    const id = await report({ at: loft, unitId: loft.rooms[0]! });
    await repairs((r) => r.change(id, { state: "closed" }), tiago);
    const first = await repairs((r) => r.hold(id));
    await repairs((r) => r.change(id, { state: "closed", outcome: "Tightened" }));
    const again = await repairs((r) => r.hold(id));
    expect(again!.closedAt).toBe(first!.closedAt);
    const [by] = await as(office, (tx) =>
      rawRows<{ by: string }>(
        tx,
        sql`select closed_by as by from maintenance_issue where id = ${id}`,
      ),
    );
    expect(by!.by).toBe(tiago);
    await repairs((r) => r.change(id, { state: "open" }));
    expect(await repairs((r) => r.hold(id))).toMatchObject({ state: "open", closedAt: null });
  });

  it("finds an old repair again by its link", async () => {
    const id = await report({ at: loft, unitId: loft.rooms[0]! });
    await as(office, (tx) =>
      tx.execute(
        sql`update maintenance_issue set state = 'closed', closed_at = now() - interval '90 days' where id = ${id}`,
      ),
    );
    expect((await repairs((r) => r.list())).map((r) => r.id)).not.toContain(id);
    expect((await repairs((r) => r.list(id))).map((r) => r.id)).toContain(id);
  });

  it("names the rooms of a house, and the one room of a home", async () => {
    const places = await repairs((r) => r.places());
    expect(places.map((p) => [p.title, p.rooms.length, p.only !== null])).toEqual([
      ["Alfama Loft", 0, true],
      ["Casa do Largo", 3, false],
    ]);
  });
});

describe("the end of a block", () => {
  const block = async (from: number, to: number, issueId?: string) => {
    const id = Id.next();
    const now = await today();
    const [u] = await as(office, (tx) =>
      rawRows<{ rt: string }>(
        tx,
        sql`select room_type_id as rt from unit where id = ${house.rooms[1]!}`,
      ),
    );
    await ops((r) =>
      r.insertBlock({
        id,
        propertyId: house.id,
        roomTypeId: u!.rt,
        unitId: house.rooms[1]!,
        dateFrom: plus(now, from),
        dateTo: plus(now, to),
        reason: "maintenance",
        reducesAvailability: true,
        ...(issueId ? { maintenanceIssueId: issueId } : {}),
      }),
    );
    return id;
  };
  const read = async (id: string) =>
    (await ops((r) => r.listBlocks())).find((b) => b.id === id) ?? null;

  it("gives back tonight and what follows, and keeps the nights behind it", async () => {
    const now = await today();
    const id = await block(-2, 3);
    expect(await ops((r) => r.endBlock(id, now))).toMatchObject({
      dateFrom: now,
      dateTo: plus(now, 3),
    });
    expect(await read(id)).toMatchObject({ dateFrom: plus(now, -2), dateTo: now });
    // a second press finds nothing left to give back
    expect(await ops((r) => r.endBlock(id, now))).toBeNull();
  });

  it("takes away one that has not begun", async () => {
    const now = await today();
    const id = await block(1, 4);
    expect(await ops((r) => r.endBlock(id, now))).toMatchObject({ dateFrom: plus(now, 1) });
    expect(await read(id)).toBeNull();
  });

  it("says on the repair until when its room is off sale", async () => {
    const now = await today();
    const issue = await report({ at: house, unitId: house.rooms[1]! });
    const id = await block(0, 5, issue);
    expect(await repairs((r) => r.hold(issue))).toMatchObject({
      block: { id, until: plus(now, 5) },
    });
    await ops((r) => r.endBlock(id, now));
    expect(await repairs((r) => r.hold(issue))).toMatchObject({ block: null });
  });
});

describe("the team", () => {
  const team = <T>(fn: (r: DrizzleTeamRepository) => Promise<T>) =>
    as(office, (tx) => fn(new DrizzleTeamRepository(tx, ORG)));

  it("lists everybody once, with their role", async () => {
    const members = await team((r) => r.members());
    expect(members.map((m) => [m.name, m.roleKey]).sort()).toEqual([
      ["Ana Clean", "cleaner"],
      ["Marta Guests", "guest_relations"],
      ["Olga Office", "ops_coordinator"],
      ["Rita Runs", "property_manager"],
      ["Tiago Tools", "maintenance_tech"],
    ]);
  });

  it("puts what somebody still had back where others see it", async () => {
    const open = await report({ at: loft, unitId: loft.rooms[0]!, description: "Broken blind" });
    const begun = await report({ at: loft, unitId: loft.rooms[0]!, description: "Loose tap" });
    const done = await report({ at: loft, unitId: loft.rooms[0]!, description: "Fixed door" });
    await repairs(async (r) => {
      await r.change(open, { assigneeId: ana, state: "assigned" });
      await r.change(begun, { assigneeId: ana, state: "in_progress" });
      await r.change(done, { assigneeId: ana, state: "closed" });
    });
    const left = await team((r) =>
      r.handBack(ana, { cleans: false, repairs: false, conversations: false }),
    );
    expect(left.repairs).toBeGreaterThanOrEqual(2);
    expect(await repairs((r) => r.hold(open))).toMatchObject({ assigneeId: null, state: "open" });
    expect(await repairs((r) => r.hold(begun))).toMatchObject({ assigneeId: null });
    // what they finished stays theirs
    expect(await repairs((r) => r.hold(done))).toMatchObject({ assigneeId: ana, state: "closed" });
    expect(
      (await ops((r) => r.listCrews())).flatMap((c) => c.members.map((m) => m.userId)),
    ).toEqual(expect.not.arrayContaining([ana]));
    // asked again, there is nothing left to hand back
    expect(
      await team((r) => r.handBack(ana, { cleans: false, repairs: false, conversations: false })),
    ).toEqual({ cleans: 0, repairs: 0, conversations: 0 });
  });

  it("keeps the work a new role can still do", async () => {
    const id = await report({ at: loft, unitId: loft.rooms[0]! });
    await repairs((r) => r.change(id, { assigneeId: tiago, state: "assigned" }));
    await team((r) => r.handBack(tiago, { cleans: false, repairs: true, conversations: false }));
    expect(await repairs((r) => r.hold(id))).toMatchObject({ assigneeId: tiago });
  });
});
