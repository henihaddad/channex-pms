import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Id } from "@pms/core";
import type { DbHandle } from "../client.js";
import * as s from "../schema/index.js";
import { withoutTenant } from "../tenant.js";
import { createTestDb } from "../testing/index.js";
import { storefrontOrg } from "./booking-engine.js";

/** Whose homes the public page `/book` shows, on an installation that several managers share. */
let handle: DbHandle;
const HARBOUR = Id.next();
const DUNE = Id.next();
const at = (named: string | null) => withoutTenant(handle.db, (tx) => storefrontOrg(tx, named));

/** A manager with one home; its booking site is there and closed until somebody opens it. */
const manager = (id: Id, name: string, slug: string) =>
  withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(s.organization)
      .values({ id, name, slug, country: "PT", defaultCurrency: "EUR" });
    const propertyId = Id.next();
    await tx.insert(s.property).values({
      id: propertyId,
      orgId: id,
      kind: "single_unit",
      title: `${name} 1`,
      currency: "EUR",
      timezone: "Europe/Lisbon",
    });
    await tx.insert(s.bookingEngineSettings).values({ propertyId, orgId: id });
  });
const open = (id: Id, enabled = true) =>
  withoutTenant(handle.db, (tx) =>
    tx.execute(sql`update booking_engine_settings set enabled = ${enabled} where org_id = ${id}`),
  );

beforeAll(async () => {
  handle = await createTestDb();
  await manager(HARBOUR, "Harbour Homes", "harbour");
  await manager(DUNE, "Dune Stays", "dune");
});
afterAll(() => handle.close());

describe("whose places /book shows", () => {
  it("opens for the only booking site there is, and for nobody once there are two", async () => {
    expect(await at(null)).toBeNull();
    await open(HARBOUR);
    expect(await at(null)).toEqual({ id: HARBOUR, name: "Harbour Homes", colour: null });
    await open(DUNE);
    expect(await at(null)).toBeNull();
  });

  it("opens for whoever the address names, by the id or by the short name", async () => {
    await withoutTenant(handle.db, (tx) =>
      tx.execute(
        sql`update booking_engine_settings set theme = '{"colour":"#0B5FFF"}' where org_id = ${DUNE}`,
      ),
    );
    expect(await at(DUNE)).toEqual({ id: DUNE, name: "Dune Stays", colour: "#0B5FFF" });
    expect(await at("harbour")).toMatchObject({ id: HARBOUR, name: "Harbour Homes" });
    expect(await at("harbour%")).toBeNull();
    expect(await at(Id.next())).toBeNull();
  });

  it("stays closed for a manager without a booking site, or without a home on it", async () => {
    await open(DUNE, false);
    expect(await at("dune")).toBeNull();
    await withoutTenant(handle.db, (tx) =>
      tx.execute(sql`update property set archived_at = now() where org_id = ${HARBOUR}`),
    );
    expect(await at("harbour")).toBeNull();
    expect(await at(null)).toBeNull();
  });
});
