import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  createProperty,
  diffProjection,
  FakeClock,
  Id,
  LocalDate,
  projectRevision,
  type Crypto,
  type Id as IdT,
} from "@pms/core";
import { createTestDb } from "../testing/index.js";
import type { DbHandle } from "../client.js";
import { withoutTenant, withTenant, type Tx } from "../tenant.js";
import * as s from "../schema/index.js";
import { DrizzlePropertyRepository } from "./properties.js";
import { DrizzleBookingRepository } from "./bookings.js";
import { DrizzleCleaningRepository } from "./cleaning.js";
import { DrizzleOperationsRepository } from "./operations.js";
import { DrizzleTeamRepository } from "./team.js";

let handle: DbHandle;
const ORG = Id.next();
const ANA = Id.next();
const RUI = Id.next();
const actor = { type: "user" as const, id: Id.next() };
const clock = new FakeClock("2026-09-01T12:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const run = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(handle.db, { orgId: ORG, actor }, fn);
const ops = <T>(fn: (repo: DrizzleOperationsRepository) => Promise<T>) =>
  run((tx) => fn(new DrizzleOperationsRepository(tx, ORG)));
let propertyId: IdT;
let unitId: IdT;
let roomTypeId: IdT;
let ratePlanId: IdT;
let n = 0;

/** A booking as the channel says it now, and the cleans planned again after it. */
async function stay(
  bookingId: string,
  from: string,
  to: string,
  status: "new" | "modified" | "cancelled" = "new",
) {
  n += 1;
  const nights = LocalDate.parse(from).daysUntil(LocalDate.parse(to));
  const days = Object.fromEntries(
    Array.from({ length: nights }, (_, i) => [LocalDate.parse(from).plusDays(i).toString(), 10000]),
  );
  await run(async (tx) => {
    const repo = new DrizzleBookingRepository(tx, ORG, crypto);
    const prev = await repo.loadProjection(bookingId);
    const revision = {
      revisionId: Id.next(),
      bookingId,
      systemId: `sys-${String(n)}`,
      propertyId,
      status,
      arrivalDate: from,
      departureDate: to,
      currency: "EUR",
      amount: 10000 * nights,
      otaName: "BookingCom",
      otaReservationCode: bookingId,
      insertedAt: clock.now().toString(),
      rooms: [
        {
          roomTypeId,
          ratePlanId,
          checkinDate: from,
          checkoutDate: to,
          days,
          occupancy: { adults: 2, children: 0, infants: 0 },
          guests: [{ name: "Ana", surname: "Silva" }],
        },
      ],
      customer: { name: "Ana", surname: "Silva" },
      services: [],
      taxes: [],
      raw: {},
    };
    const projection = projectRevision(revision, prev?.bookingId ?? Id.next(), prev);
    await repo.applyRevision({
      revision,
      projection,
      diff: diffProjection(prev, projection),
      events: [],
      now: clock.now().toString(),
    });
  });
  await ops((o) => o.replan(propertyId, "2026-09-01", "2026-12-31"));
}
/** What stands on the board that day: the type and who has it. */
const board = async (date: string) =>
  (await ops((o) => o.tasksOn(date))).map((t) => [t.type, t.assigneeName]);

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(s.organization)
      .values({ id: ORG, name: "Org", slug: "org-turn", country: "PT", defaultCurrency: "EUR" });
    for (const [id, name] of [
      [actor.id, "Ops"],
      [ANA, "Ana"],
      [RUI, "Rui"],
    ] as const)
      await tx.insert(s.user).values({ id, email: `${name}@turn.example`, name, locale: "en" });
  });
  const created = await run((tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 60,
        webhookCredentials: async () => ({ token: "turn", secretSealed: "s:x" }),
      },
      { title: "Alfama Loft", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
    ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
  unitId = created.value.units[0]!.id;
  roomTypeId = created.value.roomTypes[0]!.id;
  ratePlanId = created.value.ratePlans[0]!.id;
});
afterAll(() => handle.close());

describe("every departure has its clean, whatever happened before (OPS-1, OPS-3)", () => {
  it("cleans after a stay that took the nights of a cancelled one", async () => {
    await stay("a1", "2026-10-04", "2026-10-07");
    expect(await board("2026-10-07")).toEqual([["departure", null]]);
    await stay("a1", "2026-10-04", "2026-10-07", "cancelled");
    expect(await board("2026-10-07")).toEqual([]);
    await stay("a2", "2026-10-05", "2026-10-07");
    expect(await board("2026-10-07")).toEqual([["departure", null]]);
  });
  it("cleans after a stay whose follower was cancelled again", async () => {
    await stay("b1", "2026-11-02", "2026-11-05");
    await stay("b2", "2026-11-05", "2026-11-08");
    expect(await board("2026-11-05")).toEqual([["changeover", null]]);
    await stay("b2", "2026-11-05", "2026-11-08", "cancelled");
    expect(await board("2026-11-05")).toEqual([["departure", null]]);
    // and a third guest takes the day after all
    await stay("b3", "2026-11-05", "2026-11-07");
    expect(await board("2026-11-05")).toEqual([["changeover", null]]);
  });
  it("leaves a clean with whoever has it when somebody arrives that day after all", async () => {
    await stay("c1", "2026-11-10", "2026-11-12");
    const [task] = await ops((o) => o.tasksOn("2026-11-12"));
    await ops((o) => o.reassign(task!.id, ANA, null));
    await stay("c2", "2026-11-12", "2026-11-14");
    expect(await board("2026-11-12")).toEqual([["changeover", "Ana"]]);
    expect((await ops((o) => o.tasksOn("2026-11-12")))[0]!.id).toBe(task!.id);
    await stay("c2", "2026-11-12", "2026-11-14", "cancelled");
    expect(await board("2026-11-12")).toEqual([["departure", "Ana"]]);
  });
  it("does not ask for a second clean when somebody books the room for that evening", async () => {
    await stay("d1", "2026-11-16", "2026-11-18");
    const [task] = await ops((o) => o.tasksOn("2026-11-18"));
    await ops((o) => o.reassign(task!.id, ANA, null));
    for (const state of ["accepted", "on_site", "done"] as const)
      await ops((o) => o.setState(task!.id, state));
    await stay("d2", "2026-11-18", "2026-11-20");
    expect(await board("2026-11-18")).toEqual([["departure", "Ana"]]);
  });
  it("cleans after the owner's own stay, and not after a repair", async () => {
    const block = (from: string, to: string, reason: string) =>
      ops((o) =>
        o.insertBlock({
          id: Id.next(),
          propertyId,
          roomTypeId,
          unitId,
          dateFrom: from,
          dateTo: to,
          reason,
          reducesAvailability: true,
          createdBy: actor.id,
        }),
      );
    await block("2026-11-23", "2026-11-25", "owner_stay");
    await block("2026-11-26", "2026-11-28", "maintenance");
    await ops((o) => o.replan(propertyId, "2026-09-01", "2026-12-31"));
    expect(await board("2026-11-25")).toEqual([["departure", null]]);
    expect(await board("2026-11-28")).toEqual([]);
  });
});

describe("cleans added by hand, and those nobody needs (OPS-12)", () => {
  const add = (date: string, type: "extra" | "deep", assigneeId: string | null = null) =>
    ops((o) =>
      o.addClean({
        propertyId,
        unitId,
        date,
        type,
        from: "11:00",
        to: "15:00",
        notes: "Under the beds too",
        assigneeId,
        crewId: null,
      }),
    );
  it("keeps what was added whatever the bookings do, one of a kind a day", async () => {
    expect(await add("2026-12-02", "deep", ANA)).not.toBeNull();
    expect(await add("2026-12-02", "deep")).toBeNull();
    await stay("e1", "2026-11-30", "2026-12-02");
    await stay("e1", "2026-11-30", "2026-12-02", "cancelled");
    expect(await board("2026-12-02")).toEqual([["deep", "Ana"]]);
    const [task] = await ops((o) => o.tasksOn("2026-12-02"));
    expect(task).toMatchObject({
      addedBy: actor.id,
      notes: "Under the beds too",
      windowTo: "15:00",
    });
  });
  it("does not plan a clean again that nobody needs, until another guest leaves", async () => {
    await stay("f1", "2026-12-04", "2026-12-06");
    const [task] = await ops((o) => o.tasksOn("2026-12-06"));
    await ops((o) => o.reassign(task!.id, ANA, null));
    expect(await ops((o) => o.skipClean(task!.id))).toMatchObject({ propertyId, assigneeId: ANA });
    await stay("f1", "2026-12-04", "2026-12-06", "modified");
    expect(await board("2026-12-06")).toEqual([]);
    expect(await ops((o) => o.skippedTurnover(unitId, "2026-12-06"))).toBe(task!.id);
    // needed after all: back with whoever had it
    expect(await ops((o) => o.unskipClean(task!.id))).toMatchObject({ assigneeId: ANA });
    expect(await board("2026-12-06")).toEqual([["departure", "Ana"]]);
    await ops((o) => o.skipClean(task!.id));
    await stay("f1", "2026-12-04", "2026-12-06", "cancelled");
    await stay("f2", "2026-12-05", "2026-12-06");
    expect(await board("2026-12-06")).toEqual([["departure", null]]);
    // its place is taken by the clean after the other guest
    expect(await ops((o) => o.unskipClean(task!.id))).toBeNull();
  });
  it("does the same for the host's assistant, which works with a key and is no person", async () => {
    const key = { type: "service_account" as const, id: Id.next() };
    const asked = <T>(fn: (repo: DrizzleOperationsRepository) => Promise<T>) =>
      withTenant(handle.db, { orgId: ORG, actor: key }, (tx) =>
        fn(new DrizzleOperationsRepository(tx, ORG)),
      );
    await stay("j1", "2026-12-11", "2026-12-13");
    const [leaving] = await ops((o) => o.tasksOn("2026-12-13"));
    await asked((o) => o.skipClean(leaving!.id));
    await asked((o) =>
      o.addClean({
        propertyId,
        unitId,
        date: "2026-12-12",
        type: "extra",
        from: "11:00",
        to: "13:00",
        notes: null,
        assigneeId: null,
        crewId: null,
      }),
    );
    await stay("j1", "2026-12-11", "2026-12-13", "modified");
    expect(await board("2026-12-12")).toEqual([["extra", null]]);
    expect(await board("2026-12-13")).toEqual([]);
    expect(await asked((o) => o.unskipClean(leaving!.id))).not.toBeNull();
    expect(await board("2026-12-13")).toEqual([["departure", null]]);
  });
  it("does not take a clean off the board that has begun", async () => {
    await stay("g1", "2026-12-08", "2026-12-10");
    const [task] = await ops((o) => o.tasksOn("2026-12-10"));
    await ops((o) => o.reassign(task!.id, ANA, null));
    for (const state of ["accepted", "on_site"] as const)
      await ops((o) => o.setState(task!.id, state));
    expect(await ops((o) => o.skipClean(task!.id))).toBeNull();
    expect(await board("2026-12-10")).toEqual([["departure", "Ana"]]);
  });
});

describe("somebody cannot do a clean they were given (CLN-5)", () => {
  /** In Lisbon it is the first of October by now, and still September in London's winter clock. */
  const nowIso = "2026-09-30T23:30:00Z";
  const as = <T>(userId: string, fn: (repo: DrizzleOperationsRepository) => Promise<T>) =>
    withTenant(handle.db, { orgId: ORG, actor: { type: "user", id: userId } }, (tx) =>
      fn(new DrizzleOperationsRepository(tx, ORG)),
    );
  const no = (id: string, userId: string, why: string | null, at = nowIso) =>
    as(userId, (o) => o.decline(id, { userId, why, nowIso: at }));
  const task = async (id: string) => (await ops((o) => o.task(id)))!;
  const given = async (date: string, to: string = ANA) => {
    const id = await ops((o) =>
      o.addClean({
        propertyId,
        unitId,
        date,
        type: "extra",
        from: "11:00",
        to: "15:00",
        notes: null,
        assigneeId: to,
        crewId: null,
      }),
    );
    return id!;
  };

  it("is nobody's again at once, with who said so and why, whatever they had said before", async () => {
    const id = await given("2026-10-20");
    await as(ANA, (o) => o.setState(id, "accepted"));
    await as(ANA, (o) => o.setState(id, "on_site"));
    expect(await no(id, ANA, "My child is ill")).toBe(true);
    expect(await task(id)).toMatchObject({
      state: "planned",
      assigneeId: null,
      crewId: null,
      declined: [{ by: ANA, name: "Ana", at: nowIso, why: "My child is ill" }],
    });
    // said twice: it is theirs no more
    expect(await no(id, ANA, null)).toBe(false);
    await ops((o) => o.reassign(id, RUI, null));
    expect(await no(id, ANA, null)).toBe(false);
    const later = "2026-10-01T08:00:00Z";
    expect(await no(id, RUI, null, later)).toBe(true);
    // the last one first
    expect((await task(id)).declined.map((d) => [d.name, d.why])).toEqual([
      ["Rui", null],
      ["Ana", "My child is ill"],
    ]);
  });
  it("is forgotten when the same person does it after all, and counts once when they do not", async () => {
    const id = await given("2026-10-21");
    await no(id, ANA, "On the coast");
    await ops((o) => o.reassign(id, ANA, null));
    await no(id, ANA, "Still there", "2026-10-02T09:00:00Z");
    expect((await task(id)).declined.map((d) => d.why)).toEqual(["Still there"]);
    await ops((o) => o.reassign(id, ANA, null));
    await as(ANA, (o) => o.setState(id, "accepted"));
    expect((await task(id)).declined).toEqual([]);
  });
  it("is over with the day at the place, and with the clean", async () => {
    // half past midnight there: yesterday's clean needs nobody any more, today's still does
    const yesterday = await given("2026-09-30");
    const today = await given("2026-10-01");
    expect(await no(yesterday, ANA, null)).toBe(false);
    expect(await no(today, ANA, null)).toBe(true);
    const done = await given("2026-10-22");
    for (const state of ["accepted", "on_site", "done"] as const)
      await as(ANA, (o) => o.setState(done, state));
    expect(await no(done, ANA, null)).toBe(false);
  });
  it("goes back to where it was when it was finished by mistake", async () => {
    const id = await given("2026-10-23");
    for (const state of ["accepted", "on_site", "done", "on_site"] as const)
      await as(ANA, (o) => o.setState(id, state));
    const [row] = await run((tx) =>
      tx.select().from(s.turnoverTask).where(eq(s.turnoverTask.id, id)),
    );
    expect(row).toMatchObject({ state: "on_site", doneAt: null, doneBy: null });
    expect(row!.startedAt).not.toBeNull();
  });
});

describe("what happened to a clean (OPS-20)", () => {
  const as = <T>(userId: string, fn: (repo: DrizzleOperationsRepository) => Promise<T>) =>
    withTenant(handle.db, { orgId: ORG, actor: { type: "user", id: userId } }, (tx) =>
      fn(new DrizzleOperationsRepository(tx, ORG)),
    );
  const story = async (id: string) => (await ops((o) => o.cleanStory(id)))!;
  const given = async (date: string) =>
    (await ops((o) =>
      o.addClean({
        ...{ propertyId, unitId, date, type: "extra" as const, from: "11:00", to: "15:00" },
        ...{ notes: null, assigneeId: ANA, crewId: null },
      }),
    ))!;
  const when = expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
  const nothing = {
    ...{ acceptedAt: null, startedAt: null, doneAt: null, doneBy: null, inspectedAt: null },
    ...{ cancelledAt: null, skipped: false, skippedBy: null },
  };

  it("tells when each thing was said, one after the other", async () => {
    const id = await given("2026-11-10");
    expect(await story(id)).toEqual(nothing);
    await as(ANA, (o) => o.setState(id, "accepted"));
    expect(await story(id)).toEqual({ ...nothing, acceptedAt: when });
    await as(ANA, (o) => o.setState(id, "on_site"));
    await as(ANA, (o) => o.setState(id, "done"));
    expect(await story(id)).toEqual({
      ...nothing,
      ...{ acceptedAt: when, startedAt: when, doneAt: when },
    });
  });
  it("leaves out what nobody said, and names whoever said it for somebody else", async () => {
    const id = await given("2026-11-11");
    // Rui is told on the telephone that it is finished
    await as(RUI, async (o) => {
      for (const state of ["accepted", "on_site", "done"] as const) await o.setState(id, state);
    });
    expect(await story(id)).toEqual({ ...nothing, doneAt: when, doneBy: "Rui" });
  });
  it("does not take the yes of one person for the yes of the next", async () => {
    const id = await given("2026-11-12");
    await as(ANA, (o) => o.setState(id, "accepted"));
    await ops((o) => o.reassign(id, RUI, null));
    expect(await story(id)).toEqual(nothing);
  });
  it("tells whether somebody or the bookings called it off", async () => {
    const id = await given("2026-11-13");
    await as(RUI, (o) => o.skipClean(id));
    expect(await story(id)).toEqual({
      ...nothing,
      ...{ cancelledAt: when, skipped: true, skippedBy: "Rui" },
    });
    expect(await ops((o) => o.cleanStory(Id.next()))).toBeNull();
  });
  it("keeps a note for whoever cleans, and forgets it", async () => {
    const id = await given("2026-11-14");
    const note = async () => (await ops((o) => o.task(id)))!.notes;
    await ops((o) => o.noteOnClean(id, "The baby bed, please"));
    expect(await note()).toBe("The baby bed, please");
    await ops((o) => o.noteOnClean(id, null));
    expect(await note()).toBeNull();
  });
});

describe("who cleans a place regularly (CLN-2)", () => {
  const nowIso = "2027-01-02T09:00:00Z";
  const CREW = Id.next();
  const plan = () => ops((o) => o.replan(propertyId, "2027-01-01", "2027-03-31"));
  const book = async (id: string, from: string, to: string) => {
    await stay(id, from, to);
    await plan();
  };
  /** Name somebody for every place, or for this one; `undefined` says nothing of its own. */
  const name = (who: string | null | undefined, place: string | null = null) =>
    run(async (tx) => {
      const c = new DrizzleCleaningRepository(tx, ORG);
      const before = await c.regulars(place);
      await c.setHabits(place, who === undefined ? {} : { who });
      return c.followRegular(before, nowIso);
    });
  const coming = async () =>
    (await ops((o) => o.tasksBetween("2027-01-01", "2027-03-31"))).map((t) => [
      ...[t.date, t.assigneeName, t.state],
      ...(t.crewId === null ? [] : ["crew"]),
    ]);
  const on = async (date: string) => (await ops((o) => o.tasksOn(date)))[0]!.id;
  const yes = async (date: string) => {
    const id = await on(date);
    await ops((o) => o.setState(id, "accepted"));
  };

  beforeAll(() =>
    run(async (tx) => {
      for (const id of [ANA, RUI])
        await tx.insert(s.grant).values({
          ...{ id: Id.next(), orgId: ORG, subjectType: "user", subjectId: id, roleKey: "cleaner" },
          ...{ scopeType: "organization", scopeId: ORG },
        });
      const repo = new DrizzleOperationsRepository(tx, ORG);
      await repo.insertCrew({ id: CREW, name: "East" });
      await repo.addCrewMember(CREW, RUI);
    }),
  );

  it("has every new clean by themselves, and those that nobody has yet", async () => {
    await book("r1", "2027-01-04", "2027-01-08");
    expect(await coming()).toEqual([["2027-01-08", null, "planned"]]);
    expect(await name(ANA)).toEqual({ moved: 1, stay: 0 });
    await book("r2", "2027-01-10", "2027-01-12");
    const theirs = [
      ["2027-01-08", "Ana", "assigned"],
      ["2027-01-12", "Ana", "assigned"],
    ];
    expect(await coming()).toEqual(theirs);
    // said again, nothing follows: a clean somebody took from them on purpose stays nobody's
    const id = await on("2027-01-12");
    await ops((o) => o.reassign(id, null, null));
    expect(await name(ANA)).toEqual({ moved: 0, stay: 0 });
    expect(await coming()).toEqual([theirs[0], ["2027-01-12", null, "planned"]]);
  });
  it("takes along what the one before had by themselves, and leaves what people decided", async () => {
    await book("r3", "2027-01-14", "2027-01-16");
    await book("r4", "2027-01-18", "2027-01-20");
    await yes("2027-01-16");
    // yesterday's is over, whoever had it
    await book("r0", "2026-12-29", "2027-01-01");
    expect(await name(RUI, propertyId)).toEqual({ moved: 3, stay: 1 });
    const after = [
      ["2027-01-01", "Ana", "assigned"],
      ["2027-01-08", "Rui", "assigned", "crew"],
      ["2027-01-12", "Rui", "assigned", "crew"],
      ["2027-01-16", "Ana", "accepted"],
      ["2027-01-20", "Rui", "assigned", "crew"],
    ];
    expect(await coming()).toEqual(after);
    const given = await on("2027-01-20");
    await ops((o) => o.reassign(given, ANA, null));
    await ops((o) => o.reassign(given, RUI, CREW));
    // the way back: what was given out by hand meanwhile stays with whoever has it
    expect(await name(undefined, propertyId)).toEqual({ moved: 2, stay: 1 });
    expect((await coming()).map((c) => c[1])).toEqual(["Ana", "Ana", "Ana", "Ana", "Rui"]);
  });
  it("is not asked again for a clean they turned down", async () => {
    await withTenant(handle.db, { orgId: ORG, actor: { type: "user", id: ANA } }, async (tx) => {
      const id = await on("2027-01-08");
      await new DrizzleOperationsRepository(tx, ORG).decline(id, {
        userId: ANA,
        why: null,
        nowIso,
      });
    });
    await name(null);
    expect((await coming())[2]).toEqual(["2027-01-12", null, "planned"]);
    await name(ANA);
    expect((await coming()).slice(1, 3)).toEqual([
      ["2027-01-08", null, "planned"],
      ["2027-01-12", "Ana", "assigned"],
    ]);
  });
  it("is said of a person as well: all places, just these, or none", async () => {
    const at = (who: string, places: "all" | string[]) =>
      run(async (tx) => {
        const c = new DrizzleCleaningRepository(tx, ORG);
        await c.cleansAt(who, places);
        const { all, places: each } = await c.habits();
        return [all.who, each[0]!.own, (await c.regularOf(propertyId))?.id ?? null];
      });
    await run((tx) =>
      new DrizzleCleaningRepository(tx, ORG).setHabits(propertyId, { minutes: 60, who: null }),
    );
    // all places are all of them, also one that had said something else; the rest it said stays
    expect(await at(RUI, "all")).toEqual([RUI, { minutes: 60 }, RUI]);
    expect(await at(ANA, [propertyId])).toEqual([RUI, { minutes: 60, who: ANA }, ANA]);
    expect(await at(RUI, [])).toEqual([null, { minutes: 60, who: ANA }, ANA]);
    expect(await at(ANA, [])).toEqual([null, { minutes: 60 }, null]);
    expect(await at(ANA, "all")).toEqual([ANA, { minutes: 60 }, ANA]);
  });
  it("is nobody at a place that says so, and nobody after they left the team", async () => {
    const regular = () => run((tx) => new DrizzleCleaningRepository(tx, ORG).regularOf(propertyId));
    expect(await regular()).toEqual({ id: ANA, crewId: null });
    await name(null, propertyId);
    expect(await regular()).toBeNull();
    await name(RUI, propertyId);
    expect(await regular()).toEqual({ id: RUI, crewId: CREW });
    const off = (who: string) =>
      run((tx) =>
        new DrizzleTeamRepository(tx, ORG).handBack(who, {
          ...{ cleans: false, repairs: true, conversations: true },
        }),
      );
    await off(RUI);
    // it was said for this place alone, so it does not fall to whoever cleans the others
    expect(await regular()).toBeNull();
    await off(ANA);
    await name(undefined, propertyId);
    expect(await regular()).toBeNull();
    expect((await coming()).slice(1).every((c) => c[1] === null)).toBe(true);
    await book("r5", "2027-02-01", "2027-02-03");
    expect((await coming()).at(-1)).toEqual(["2027-02-03", null, "planned"]);
  });
  it("counts only while their access lasts", async () => {
    await name(ANA);
    const regular = () => run((tx) => new DrizzleCleaningRepository(tx, ORG).regulars());
    expect(await regular()).toEqual([{ propertyId, who: ANA }]);
    await run((tx) =>
      tx
        .update(s.grant)
        .set({ expiresAt: "2026-01-01T00:00:00Z" })
        .where(eq(s.grant.subjectId, ANA)),
    );
    expect(await regular()).toEqual([{ propertyId, who: null }]);
    await name(null);
  });
});

describe("how places are cleaned (OPS-13), and what is ticked off (OPS-14)", () => {
  const cleaning = <T>(fn: (repo: DrizzleCleaningRepository) => Promise<T>) =>
    run((tx) => fn(new DrizzleCleaningRepository(tx, ORG)));
  const midStay = async () =>
    (await ops((o) => o.tasksBetween("2026-12-14", "2026-12-28")))
      .filter((t) => t.type === "mid_stay")
      .map((t) => t.date);
  it("cleans during a long stay as often as all places say, or as this one does", async () => {
    await stay("h1", "2026-12-14", "2026-12-28");
    expect(await midStay()).toEqual([]);
    await cleaning((c) => c.setHabits(null, { minutes: 90, every: 7 }));
    await ops((o) => o.replan(propertyId, "2026-09-01", "2026-12-31"));
    expect(await midStay()).toEqual(["2026-12-21"]);
    await cleaning((c) => c.setHabits(propertyId, { every: 4 }));
    await ops((o) => o.replan(propertyId, "2026-09-01", "2026-12-31"));
    expect(await midStay()).toEqual(["2026-12-18", "2026-12-22", "2026-12-26"]);
    expect(await cleaning((c) => c.habitsOf(propertyId))).toEqual({
      ...{ minutes: 90, every: 4, who: null },
    });
    expect((await ops((o) => o.tasksOn("2026-12-28")))[0]!.wholeMinutes).toBe(90);
    await cleaning((c) => c.setHabits(propertyId, { every: 0 }));
    await ops((o) => o.replan(propertyId, "2026-09-01", "2026-12-31"));
    expect(await midStay()).toEqual([]);
    expect(await cleaning((c) => c.habits())).toEqual({
      all: { minutes: 90, every: 7, who: null },
      places: [{ propertyId, title: "Alfama Loft", own: { every: 0 } }],
    });
  });
  it("has one list of a kind, and what one place needs after it", async () => {
    const beds = { key: "beds", label: "Beds made", requiresPhoto: true };
    const plants = { key: "plants", label: "Plants watered", requiresPhoto: false };
    const list = (propertyId: string | null, items: (typeof beds)[]) =>
      cleaning((c) => c.saveChecklist({ taskType: "changeover", propertyId, items }));
    await list(null, [{ ...beds, label: "Beds" }]);
    await list(null, [beds]);
    await list(propertyId, [plants]);
    expect(await cleaning((c) => c.checklists())).toEqual([
      { taskType: "changeover", propertyId: null, items: [beds] },
      { taskType: "changeover", propertyId, items: [plants] },
    ]);
    // a check-out clean without a list of its own uses the one there is
    expect(await cleaning((c) => c.checklistFor("departure", propertyId))).toEqual([beds, plants]);
    await list(null, []);
    expect(await cleaning((c) => c.checklistFor("changeover", propertyId))).toEqual([plants]);
  });
});
