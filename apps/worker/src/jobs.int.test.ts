import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { FakeClock, Id, LocalDate, type DomainEvent } from "@pms/core";
import { createTestDb } from "@pms/db/testing";
import {
  drainOutbox,
  enqueueOutbox,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type OutboxPublisher,
} from "@pms/db";
import {
  extendHorizons,
  runDailyCloses,
  runOtbSnapshots,
  verifyAllAuditChains,
  type SnapshotSource,
} from "@pms/jobs";
import type { Logger } from "@pms/runtime";
import { startOutboxPublisher } from "./jobs/outbox-publisher.js";

let handle: DbHandle;
const ORG = Id.next();
const PROP = Id.next();
const lines: Array<{ about: Record<string, unknown>; what: string }> = [];
const quiet = {
  info: () => undefined,
  warn: () => undefined,
  error: (about: Record<string, unknown>, what: string) => void lines.push({ about, what }),
} as unknown as Logger;

const seed = (orgId: string, slug: string) =>
  withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: orgId, name: slug, slug, country: "PT", defaultCurrency: "EUR" }),
  );
const list = (orgId: string, id: string, timezone: string) =>
  withTenant(handle.db, { orgId, actor: { type: "system", id: "seed" } }, (tx) =>
    tx.insert(schema.property).values({
      id,
      orgId,
      kind: "multi_unit",
      title: "Alfama 2B",
      currency: "EUR",
      timezone,
      state: "live",
    }),
  );

beforeAll(async () => {
  handle = await createTestDb();
  await seed(ORG, "o");
  await list(ORG, PROP, "Europe/Lisbon");
});
afterAll(() => handle.close());

describe("otb snapshot job", () => {
  const source: SnapshotSource = {
    onTheBooks: async (_tx, _p, from, days) =>
      Array.from({ length: Math.min(days, 3) }, (_, i) => ({
        stayDate: from.plusDays(i),
        roomsAvailable: 1,
        roomsSold: i === 0 ? 1 : 0,
        roomRevenueMinor: i === 0 ? 12_000 : 0,
        currency: "EUR",
      })),
  };

  it("writes once per property-local day, after 02:00 local, and is idempotent", async () => {
    const before2am = new FakeClock("2026-09-02T00:30:00Z"); // 01:30 Lisbon (WEST)
    expect(await runOtbSnapshots(handle.db, before2am, source, quiet)).toBe(0);
    const after2am = new FakeClock("2026-09-02T01:30:00Z"); // 02:30 Lisbon
    expect(await runOtbSnapshots(handle.db, after2am, source, quiet)).toBe(3);
    expect(await runOtbSnapshots(handle.db, after2am, source, quiet)).toBe(0);
    const rows = await withTenant(
      handle.db,
      { orgId: ORG, actor: { type: "system", id: "t" } },
      (tx) => tx.select().from(schema.otbSnapshot),
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      snapshotDate: "2026-09-02",
      stayDate: "2026-09-02",
      roomsSold: 1,
      roomRevenueMinor: 12_000,
    });
    expect(LocalDate.parse(rows[0]!.snapshotDate).toString()).toBe("2026-09-02");
  });
});

describe("outbox publisher", () => {
  it("drains through the publisher", async () => {
    const ev: Omit<DomainEvent, "id"> = {
      orgId: ORG,
      type: "ari.changed",
      aggregate: { kind: "property", id: PROP },
      payload: {},
      dedupeKey: "ari:1",
      occurredAt: new Date().toISOString(),
    };
    await withTenant(handle.db, { orgId: ORG, actor: { type: "system", id: "t" } }, (tx) =>
      enqueueOutbox(tx, ev),
    );
    const published: string[] = [];
    const stop = startOutboxPublisher(
      handle.db,
      {
        publish: async (e) => {
          published.push(e.dedupeKey);
        },
      },
      {
        intervalMs: 50,
        onError: (e) => {
          throw e;
        },
      },
    );
    await new Promise((r) => setTimeout(r, 300));
    await stop();
    expect(published).toEqual(["ari:1"]);
    const pending = await handle.db.execute(
      sql`select count(*)::int as n from outbox_event where published_at is null`,
    );
    expect((Array.isArray(pending) ? pending : pending.rows)[0]).toMatchObject({ n: 0 });
  });
});

describe("an event the queue will not take", () => {
  it("is reported, stays in the outbox and holds nobody up", async () => {
    const event = (n: number, type = "ari.changed"): Omit<DomainEvent, "id"> => ({
      orgId: ORG,
      type,
      aggregate: { kind: "property", id: PROP },
      payload: {},
      dedupeKey: `${type}:${String(n)}`,
      occurredAt: new Date(Date.UTC(2026, 8, 2, 8, 0, n)).toISOString(),
    });
    await withTenant(handle.db, { orgId: ORG, actor: { type: "system", id: "t" } }, async (tx) => {
      // more of them than one batch, and all older than the good one
      for (let i = 0; i < 5; i++) await enqueueOutbox(tx, event(i, "bad.event"));
      await enqueueOutbox(tx, event(50));
    });
    const got: string[] = [];
    const refused: Array<[string, number]> = [];
    const publisher: OutboxPublisher = {
      publish: async (e) => {
        if (e.type === "bad.event") throw new Error("no");
        got.push(e.dedupeKey);
      },
      refused: (e, _error, tries) => {
        refused.push([e.dedupeKey, tries]);
      },
    };
    await drainOutbox(handle.db, publisher, 5);
    expect(got).toEqual([]);
    expect(refused).toHaveLength(5);
    expect(await drainOutbox(handle.db, publisher, 5)).toBe(1);
    expect(got).toEqual(["ari.changed:50"]);
    expect(Math.max(...refused.map(([, tries]) => tries))).toBe(2);
    const [left] = await withoutTenant(handle.db, (tx) =>
      rawRows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from outbox_event where published_at is null`,
      ),
    );
    expect(left!.n).toBe(5);
  });
});

describe("audit verify job", () => {
  it("reports every org", async () => {
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    const results = await verifyAllAuditChains(handle.db, sha, quiet);
    expect(results).toEqual([{ orgId: ORG, ok: true }]);
  });
});

describe("an organization in disorder", () => {
  const OTHER = Id.next();
  const NOWHERE = Id.next();
  const AFTER = Id.next();
  const clock = new FakeClock("2026-09-03T01:30:00Z");
  const source: SnapshotSource = {
    onTheBooks: async (_tx, _p, from) => [
      {
        stayDate: from,
        roomsAvailable: 1,
        roomsSold: 0,
        roomRevenueMinor: 0,
        currency: "EUR",
      },
    ],
  };
  // the listing whose clock nobody knows stands between two that are in order
  beforeAll(async () => {
    await seed(OTHER, "other");
    await list(OTHER, NOWHERE, "Atlantis/Main_Street");
    await list(OTHER, AFTER, "Europe/Lisbon");
  });

  it("costs no other listing its picture of the day, and says whose is missing", async () => {
    lines.length = 0;
    expect(await runOtbSnapshots(handle.db, clock, source, quiet)).toBe(2);
    expect(lines.map((l) => l.what)).toEqual(["otb.snapshot.failed"]);
    expect(lines[0]!.about).toMatchObject({ orgId: OTHER, propertyId: NOWHERE });
  });

  it("closes the day everywhere else", async () => {
    lines.length = 0;
    expect(await runDailyCloses({ db: handle.db, clock, log: quiet })).toEqual({ closed: 2 });
    expect(lines.map((l) => [l.what, l.about.propertyId])).toEqual([
      ["daily_close.failed", NOWHERE],
    ]);
  });

  it("extends every calendar that can be extended", async () => {
    lines.length = 0;
    const plan = async (orgId: string, propertyId: string) =>
      withTenant(handle.db, { orgId, actor: { type: "system", id: "seed" } }, async (tx) => {
        const [roomTypeId, ratePlanId] = [Id.next(), Id.next()];
        await tx.insert(schema.roomType).values({
          id: roomTypeId,
          orgId,
          propertyId,
          title: "Flat",
          countOfRooms: 1,
          occAdults: 2,
        });
        await tx.insert(schema.ratePlan).values({
          id: ratePlanId,
          orgId,
          propertyId,
          roomTypeId,
          title: "Standard",
          currency: "EUR",
        });
        await tx.insert(schema.rateDay).values({
          orgId,
          propertyId,
          ratePlanId,
          date: "2026-09-03",
          values: { rate: 10_000 },
          source: "seed",
        });
      });
    await plan(ORG, PROP);
    await plan(OTHER, NOWHERE);
    await plan(OTHER, AFTER);
    const r = await extendHorizons({ db: handle.db, clock, log: quiet, horizonDays: 10 });
    expect(r).toEqual({ plans: 2, cells: 18 });
    expect(lines.map((l) => l.what)).toEqual(["horizon.extend.plan_failed"]);
  });
});
