import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  diffProjection,
  FakeClock,
  Id,
  projectRevision,
  type BookingRevisionPayload,
  type Crypto,
  type Id as IdT,
} from "@pms/core";
import { createTestDb } from "../testing/index.js";
import type { DbHandle } from "../client.js";
import { rawRows, withoutTenant, withTenant, type Tx } from "../tenant.js";
import { sql } from "drizzle-orm";
import * as s from "../schema/index.js";
import { DrizzleAssistantRepository } from "./assistant.js";
import { DrizzleBookingRepository } from "./bookings.js";
import { DrizzleGuideRepository } from "./guides.js";
import { DrizzlePropertyRepository } from "./properties.js";

/** The connection to a model through real SQL (spec 09 §9.3a): sealed key, one tenant, no secrets out. */
let handle: DbHandle;
const ORG = Id.next();
const OTHER = Id.next();
const actor = { type: "user" as const, id: Id.next() };
const clock = new FakeClock("2026-12-01T12:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `sealed:${Buffer.from(p).toString("base64")}`,
  open: async (p) => Buffer.from(p.slice(7), "base64").toString(),
};
const run = <T>(orgId: IdT, fn: (tx: Tx) => Promise<T>) =>
  withTenant(handle.db, { orgId, actor }, fn);
const repo = (tx: Tx, orgId = ORG) => new DrizzleAssistantRepository(tx, orgId, crypto);
const KEY = "sk-example-000000000000-9f3b";
const claude = {
  provider: "claude" as const,
  baseUrl: null,
  key: KEY,
  model: "m-large",
  modelName: "Large",
  features: ["draft" as const],
  tone: "neutral" as const,
  instructions: null,
};
let propertyId: IdT;
let bookingId = "";

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    for (const [id, slug] of [
      [ORG, "org-assist"],
      [OTHER, "org-assist-other"],
    ] as const)
      await tx
        .insert(s.organization)
        .values({ id, name: slug, slug, country: "PT", defaultCurrency: "EUR" });
    await tx.insert(s.user).values({
      id: actor.id,
      email: "ops@assist.example",
      name: "Rita",
      passwordHash: "x",
      locale: "en",
    });
  });
  const created = await run(ORG, (tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 60,
        webhookCredentials: async () => ({ token: "ta", secretSealed: "sealed:eA==" }),
      },
      { title: "Casa", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
    ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
  const roomTypeId = created.value.roomTypes[0]!.id;
  const revision: BookingRevisionPayload = {
    revisionId: Id.next(),
    bookingId: "cx-assist-1",
    systemId: "sys-1",
    propertyId,
    status: "new",
    arrivalDate: "2026-12-04",
    departureDate: "2026-12-05",
    currency: "EUR",
    amount: 10000,
    otaName: "BookingCom",
    otaReservationCode: "ASSIST1",
    insertedAt: "2026-12-01T10:00:00Z",
    rooms: [
      {
        roomTypeId,
        ratePlanId: created.value.ratePlans[0]!.id,
        checkinDate: "2026-12-04",
        checkoutDate: "2026-12-05",
        days: { "2026-12-04": 10000 },
        occupancy: { adults: 2, children: 0, infants: 0 },
        guests: [{ name: "Bruno", surname: "Costa" }],
      },
    ],
    customer: { name: "Ana", surname: "Silva", email: "ana@example.com", language: "pt" },
    services: [],
    taxes: [],
    raw: {},
  };
  bookingId = await run(ORG, async (tx) => {
    const next = projectRevision(revision, Id.next());
    await new DrizzleBookingRepository(tx, ORG, crypto).applyRevision({
      revision,
      projection: next,
      diff: diffProjection(null, next),
      events: [],
      now: clock.now().toString(),
    });
    return next.bookingId;
  });
});
afterAll(async () => handle.close());

describe("the connected model", () => {
  it("is absent until somebody connects one, then says who did and never shows the key", async () => {
    expect(await run(ORG, (tx) => repo(tx).get())).toBeNull();
    expect(await run(ORG, (tx) => repo(tx).key())).toBeNull();
    await run(ORG, (tx) => repo(tx).connect(claude, actor.id, "2026-12-01T12:00:00Z"));
    const c = await run(ORG, (tx) => repo(tx).get());
    expect(c).toMatchObject({
      provider: "claude",
      model: "m-large",
      keyHint: "9f3b",
      acceptedBy: "Rita",
      features: ["draft"],
      lastOkAt: null,
      lastError: null,
    });
    expect(JSON.stringify(c)).not.toContain(KEY);
    expect(await run(ORG, (tx) => repo(tx).key())).toBe(KEY);
    const [raw] = await run(ORG, (tx) =>
      rawRows<{ key_enc: string }>(tx, sql`select key_enc from assistant_connection`),
    );
    expect(raw!.key_enc).not.toContain("example");
  });

  it("belongs to one organization", async () => {
    expect(await run(OTHER, (tx) => repo(tx, OTHER).get())).toBeNull();
    expect(await run(OTHER, (tx) => repo(tx, ORG).key())).toBeNull();
    await run(OTHER, (tx) => repo(tx, ORG).disconnect());
    expect(await run(ORG, (tx) => repo(tx).get())).not.toBeNull();
  });

  it("changes its settings without the key, and shows an error only while it is the latest news", async () => {
    await run(ORG, (tx) =>
      repo(tx).settings(
        {
          model: "m-small",
          modelName: "Small",
          features: ["draft", "translate"],
          tone: "formal",
          instructions: "We say tu.",
        },
        "2026-12-02T09:00:00Z",
      ),
    );
    await run(ORG, (tx) => repo(tx).note("busy", "2026-12-02T10:00:00Z"));
    expect(await run(ORG, (tx) => repo(tx).get())).toMatchObject({
      model: "m-small",
      tone: "formal",
      instructions: "We say tu.",
      lastError: "busy",
    });
    await run(ORG, (tx) => repo(tx).note(null, "2026-12-02T11:00:00Z"));
    const c = await run(ORG, (tx) => repo(tx).get());
    expect(c!.lastError).toBeNull();
    expect(c!.lastOkAt).toContain("2026-12-02");
    expect(await run(ORG, (tx) => repo(tx).key())).toBe(KEY);
  });

  it("refuses a connection that makes no sense, whatever the code above it did", async () => {
    await expect(
      run(ORG, (tx) =>
        repo(tx).connect({ ...claude, key: null }, actor.id, "2026-12-01T12:00:00Z"),
      ),
    ).rejects.toThrow();
    await expect(
      run(ORG, (tx) =>
        repo(tx).connect({ ...claude, provider: "compatible" }, actor.id, "2026-12-01T12:00:00Z"),
      ),
    ).rejects.toThrow();
  });

  it("knows the names, the Wi-Fi password and the door code that must stay here", async () => {
    await run(ORG, async (tx) => {
      await new DrizzleGuideRepository(tx, ORG).save(
        propertyId,
        "en",
        {
          sections: [
            {
              kind: "wifi",
              heading: null,
              body: "",
              fields: { name: "Casa", password: "saudade2026" },
            },
          ],
        },
        actor.id,
      );
      await tx.insert(s.accessCredential).values({
        id: Id.next(),
        orgId: ORG,
        propertyId,
        bookingId,
        opens: "door",
        valueEnc: await crypto.seal("4471#"),
        valueMasked: "••••#",
        validFrom: "2026-12-04T15:00:00Z",
        validTo: "2026-12-05T11:00:00Z",
      });
    });
    const known = await run(ORG, (tx) => repo(tx).known(propertyId, bookingId));
    expect([...known.names].sort()).toEqual(["Ana Silva", "Bruno Costa"]);
    expect([...known.secrets].sort()).toEqual(["4471#", "saudade2026"]);
    // a conversation without a booking still knows the house
    expect(await run(ORG, (tx) => repo(tx).known(propertyId, null))).toEqual({
      names: [],
      secrets: ["saudade2026"],
    });
  });

  it("is gone, key and all, when somebody disconnects it", async () => {
    await run(ORG, (tx) => repo(tx).disconnect());
    expect(await run(ORG, (tx) => repo(tx).get())).toBeNull();
    expect(await run(ORG, (tx) => repo(tx).key())).toBeNull();
  });
});
