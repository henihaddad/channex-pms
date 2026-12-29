import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { createProperty, FakeClock, Id, type Id as IdT } from "@pms/core";
import { createTestDb } from "../testing/index.js";
import type { DbHandle } from "../client.js";
import { rawRows, withoutTenant, withTenant, type Tx } from "../tenant.js";
import * as s from "../schema/index.js";
import { DrizzleCleanPhotoRepository, type NewCleanPhoto } from "./clean-photos.js";
import { DrizzleOperationsRepository } from "./operations.js";
import { DrizzlePropertyRepository } from "./properties.js";
import { DrizzleRepairRepository } from "./repairs.js";

/** Photos of a clean (spec 08 OPS-8): there once, however often a phone sends them. */
let handle: DbHandle;
const ORG = Id.next();
const OTHER = Id.next();
const ANA = Id.next();
const TIAGO = Id.next();
let home: { id: IdT; unitId: IdT };
let cleanId: string;

const at = <T>(fn: (tx: Tx) => Promise<T>, orgId: IdT = ORG) =>
  withTenant(handle.db, { orgId, actor: { type: "user", id: ANA } }, fn);
const photos = <T>(fn: (r: DrizzleCleanPhotoRepository) => Promise<T>, orgId: IdT = ORG) =>
  at((tx) => fn(new DrizzleCleanPhotoRepository(tx, orgId)), orgId);
const clean = async () => {
  const task = await at((tx) => new DrizzleOperationsRepository(tx, ORG).task(cleanId));
  return task!;
};

const picture = (what: string) => {
  const bytes = Uint8Array.from([0xff, 0xd8, 0xff, ...new TextEncoder().encode(what)]);
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
};
const photo = (what: string, o: Partial<NewCleanPhoto> = {}): NewCleanPhoto => ({
  ...{ id: Id.next(), taskId: cleanId, itemKey: null, issueId: null, takenBy: ANA },
  ...{ takenAt: "2026-10-04T10:00:00.000Z", ...picture(what), ...o },
});
const problem = async (): Promise<string> => {
  const id = Id.next();
  const what = { reportedVia: "cleaner", severity: "normal", category: "general" };
  await at((tx) =>
    new DrizzleOperationsRepository(tx, ORG).insertIssue({
      ...{ id, propertyId: home.id, unitId: home.unitId, taskId: cleanId, ...what },
      description: "The lamp in the hall is broken",
    }),
  );
  return id;
};

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    for (const id of [ORG, OTHER])
      await tx.insert(s.organization).values({
        ...{ id, name: "Photos", slug: `photos-${id}`, country: "PT", defaultCurrency: "EUR" },
      });
    for (const [id, name] of [
      [ANA, "Ana"],
      [TIAGO, "Tiago"],
    ] as const)
      await tx
        .insert(s.user)
        .values({ id, email: `${id}@example.com`, name, locale: "en", passwordHash: "x" });
  });
  home = await at(async (tx) => {
    const made = await createProperty(
      {
        ...{ repo: new DrizzlePropertyRepository(tx, ORG), orgId: ORG, horizonDays: 30 },
        clock: new FakeClock("2026-10-01T12:00:00Z"),
        webhookCredentials: async () => ({ token: "t", secretSealed: "s:x" }),
      },
      { title: "Loft", currency: "EUR", timezone: "Europe/Lisbon", kind: "single_unit" },
    );
    if (!made.ok) throw made.error;
    const { id } = made.value.property;
    const [unit] = await rawRows<{ id: IdT }>(
      tx,
      sql`select id from unit where property_id = ${id}`,
    );
    return { id, unitId: unit!.id };
  });
});
afterAll(async () => handle.close());
let day = 0;
beforeEach(async () => {
  day += 1;
  const added = await at((tx) =>
    new DrizzleOperationsRepository(tx, ORG).addClean({
      ...{ propertyId: home.id, unitId: home.unitId, type: "deep", from: "10:00", to: "15:00" },
      ...{ date: `2026-10-${String(day).padStart(2, "0")}`, notes: null },
      ...{ assigneeId: ANA, crewId: null },
    }),
  );
  cleanId = added!;
});

describe("photos of a clean (OPS-8)", () => {
  it("stand with it in the order they were taken, each with what it is of", async () => {
    const issueId = await problem();
    const later = photo("the bed", { itemKey: "beds", takenAt: "2026-10-04T10:05:00.000Z" });
    const lamp = photo("the lamp", { issueId, takenAt: "2026-10-04T10:02:00.000Z" });
    const hall = photo("the hall");
    for (const p of [later, lamp, hall]) expect(await photos((r) => r.add(p))).toBe(p.id);
    const seen = ({ id, itemKey, issueId: of, takenAt }: NewCleanPhoto) => ({
      ...{ id, itemKey, issueId: of, takenAt },
    });
    expect((await clean()).photos).toEqual([hall, lamp, later].map(seen));

    // and those of a problem stand with the repair
    const [repair] = await at((tx) => new DrizzleRepairRepository(tx, ORG).list());
    expect(repair?.photos).toEqual([seen(lamp)]);
  });

  it("are there once, however often the phone sends them", async () => {
    const p = photo("the bed", { itemKey: "beds" });
    expect(await photos((r) => r.add(p))).toBe(p.id);
    // no answer came: the same one again
    expect(await photos((r) => r.add(p))).toBe(p.id);
    // the same picture picked a second time is the one from before …
    expect(await photos((r) => r.add({ ...p, id: Id.next() }))).toBe(p.id);
    // … and proves another step as well
    const other = { ...p, id: Id.next(), itemKey: "floor" };
    expect(await photos((r) => r.add(other))).toBe(other.id);
    expect((await clean()).photos.map((x) => x.itemKey).sort()).toEqual(["beds", "floor"]);
  });

  it("are shown with who has to do with them, and to nobody of another organization", async () => {
    const issueId = await problem();
    const lamp = photo("the lamp", { issueId });
    await photos((r) => r.add(lamp));
    await at((tx) => new DrizzleRepairRepository(tx, ORG).change(issueId, { assigneeId: TIAGO }));
    const shown = await photos((r) => r.find(lamp.id));
    expect(shown).toMatchObject({ issueId, takenBy: ANA, cleanerId: ANA, repairerId: TIAGO });
    expect(Buffer.from(shown!.bytes).equals(Buffer.from(lamp.bytes))).toBe(true);

    expect(await photos((r) => r.find(lamp.id), OTHER)).toBeNull();
    await photos((r) => r.remove(cleanId, lamp.id), OTHER);
    expect((await clean()).photos).toHaveLength(1);
    // an id that is in use elsewhere is nobody's here
    const theirs = { ...lamp, taskId: Id.next(), issueId: null };
    expect(await photos((r) => r.add(theirs), OTHER)).toBeNull();
  });

  it("go when they were taken by mistake, and only from the clean they are of", async () => {
    const p = photo("a thumb");
    await photos((r) => r.add(p));
    await photos((r) => r.remove(Id.next(), p.id));
    expect((await clean()).photos).toHaveLength(1);
    await photos((r) => r.remove(cleanId, p.id));
    expect((await clean()).photos).toEqual([]);
  });
});
