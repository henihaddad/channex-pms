import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProperty, FakeClock, Id, type Id as IdT } from "@pms/core";
import {
  DrizzleAuditWriter,
  DrizzleOperationsRepository,
  DrizzlePropertyRepository,
  rawRows,
  schema,
  sql,
  uuids,
  withoutTenant,
  withTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { createTestDb } from "@pms/db/testing";
import { activity, FIND } from "./activity";
import type { ActorCtx } from "./with-permission";

/** The activity log looks up what an entry is about in tables of every part of the product. */
let handle: DbHandle;
const ORG = Id.next();
const OLGA = Id.next();
const actor = { type: "user" as const, id: OLGA };
const at = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(handle.db, { orgId: ORG, actor }, fn);

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx.insert(schema.organization).values({
      ...{ id: ORG, name: "Log", slug: `log-${ORG}`, country: "PT", defaultCurrency: "EUR" },
    });
    await tx.insert(schema.user).values({ id: OLGA, email: "olga@t.example", name: "Olga" });
  });
});
afterAll(() => handle.close());

describe("the activity log", () => {
  it("finds every kind of thing it can name, in the tables as they are", async () => {
    const lost: string[] = [];
    for (const [kind, find] of Object.entries(FIND))
      await at((tx) => rawRows(tx, find(uuids([Id.next()])))).catch(() => lost.push(kind));
    expect(lost).toEqual([]);
  });

  it("names a repair by its place and its room, and leads to it", async () => {
    const issueId = Id.next();
    const { entries } = await at(async (tx) => {
      const made = await createProperty(
        {
          ...{ repo: new DrizzlePropertyRepository(tx, ORG), orgId: ORG, horizonDays: 30 },
          clock: new FakeClock("2026-10-01T12:00:00Z"),
          webhookCredentials: async () => ({ token: "t", secretSealed: "s:x" }),
        },
        {
          ...{ title: "Casa do Largo", currency: "EUR", timezone: "Europe/Lisbon" },
          ...{ kind: "multi_unit", ratePlans: [{ title: "Standard", baseRateMinor: 9000 }] },
          roomTypes: [{ title: "Double", countOfRooms: 1, occAdults: 2, occChildren: 0 }],
        },
      );
      if (!made.ok) throw made.error;
      const { id } = made.value.property;
      const [unit] = await rawRows<{ id: IdT }>(
        tx,
        sql`update unit set name = 'Room 2' where property_id = ${id} returning id`,
      );
      await new DrizzleOperationsRepository(tx, ORG).insertIssue({
        ...{ id: issueId, propertyId: id, unitId: unit!.id, reportedVia: "staff" },
        ...{ severity: "normal", category: "general", description: "The shower drips" },
      });
      await new DrizzleAuditWriter(tx, (x) => createHash("sha256").update(x).digest("hex")).append({
        ...{ orgId: ORG, actor, action: "maintenance:assign", surface: "web" },
        subject: { kind: "maintenance_issue", id: issueId },
        occurredAt: "2026-10-01T12:00:00Z",
      });
      return activity({ tx, orgId: ORG, locale: "en" } as ActorCtx, {});
    });
    expect(entries).toMatchObject([
      {
        ...{ action: "maintenance:assign", who: { type: "user", name: "Olga" } },
        about: { name: "Casa do Largo · Room 2", href: `/maintenance?issue=${issueId}` },
      },
    ]);
  });
});
