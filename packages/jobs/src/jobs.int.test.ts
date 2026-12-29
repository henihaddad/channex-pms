import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { createProperty, FakeClock, Id, type Crypto } from "@pms/core";
import { FakeProvider, withIdMap } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  AriStorePerCall,
  DrizzleChannelRepository,
  storeInboundWebhook,
  DrizzlePropertyRepository,
  asSystem,
  drainOutbox,
  rawRows,
  RemotePropertyTaken,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
} from "@pms/db";
import { MemoryCircuitBreaker, pushProperty, TokenBucket } from "@pms/sync";
import { createLogger } from "@pms/runtime";
import { runProvisioning, markLiveIfSynced, propertiesToProvision } from "./provisioning.js";
import { markAllPending } from "./ari-events.js";
import { extendHorizons } from "./horizon.js";
import { processWebhook } from "./worker/webhook-ingest.js";
import {
  activateConnection,
  pauseConnection,
  pollChannelHealth,
  removeConnection,
  syncMappings,
  systemRunner,
} from "./channels.js";

let handle: DbHandle;
const ORG = Id.next();
const actor = { type: "system" as const, id: "t" };
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-09-01T12:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const fake = new FakeProvider({
  seed: 7,
  rules: [{ op: "ensureRoomType", times: 1, fault: "5xx" }],
});
let propertyId: string;

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-jobs", country: "PT", defaultCurrency: "EUR" }),
  );
  const created = await withTenant(handle.db, { orgId: ORG, actor }, (tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 30,
        webhookCredentials: async () => ({ token: "tok-jobs", secretSealed: "s:secret" }),
      },
      { title: "Chiado Studio", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
    ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
});
afterAll(() => handle.close());

const deps = { provider: fake, clock, crypto, log, callbackBase: "https://pms.example" };

async function pushOnce(id = propertyId, today?: string): Promise<void> {
  const idMap = await asSystem(handle.db, ORG, (tx) =>
    new DrizzlePropertyRepository(tx, ORG).idMap(id),
  );
  await pushProperty({
    orgId: ORG,
    propertyId: id,
    provider: withIdMap(fake, idMap),
    store: new AriStorePerCall(handle.db, ORG),
    limiter: new TokenBucket(clock, { baseRatePerSecond: 1000, burst: 1000 }),
    breaker: new MemoryCircuitBreaker(clock, { failureThreshold: 5, cooldownMs: 1000 }),
    clock,
    meta: { dedupeKey: `t:${String(Math.random())}`, requestId: "t" },
    verifySampleRate: 0,
    ...(today ? { today } : {}),
    log,
  });
}

/** A listing of its own, with `nights` nights from the day it is made. */
async function newListing(title: string, timezone: string, nights: number): Promise<string> {
  const created = await withTenant(handle.db, { orgId: ORG, actor }, (tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: nights,
        webhookCredentials: async () => ({ token: `tok-${title}`, secretSealed: "s:secret" }),
      },
      { title, kind: "single_unit", currency: "EUR", timezone },
    ),
  );
  if (!created.ok) throw created.error;
  return created.value.property.id;
}

/** How many of a listing's nights stand where, prices and free rooms together. */
async function nightsByState(id: string): Promise<Record<string, number>> {
  const rows = await asSystem(handle.db, ORG, (tx) =>
    rawRows<{ state: string; n: number }>(
      tx,
      sql`select state, count(*)::int as n from (
            select sync_state as state from rate_day where property_id = ${id}
            union all select sync_state from availability_day where property_id = ${id}) x group by 1`,
    ),
  );
  return Object.fromEntries(rows.map((r) => [r.state, r.n]));
}

describe("provisioning (PROV-1..5)", () => {
  it("resumes after a failed step without orphaning provider rows, records ids per step, ends live after the initial push", async () => {
    const d = { ...deps, db: handle.db };
    // the property is created with state_length at our horizon (docs: Hotels Collection; Channex defaults to 500)
    const seen: Array<Record<string, unknown> | undefined> = [];
    const realEnsure = fake.ensureProperty.bind(fake);
    fake.ensureProperty = async (spec, ...rest) => {
      seen.push(spec.settings);
      return realEnsure(spec, ...rest);
    };
    expect(await propertiesToProvision(handle.db)).toEqual([{ orgId: ORG, propertyId }]);
    await expect(runProvisioning(d, { orgId: ORG, propertyId })).rejects.toThrow(/simulated 5xx/);
    let st = await asSystem(handle.db, ORG, (tx) =>
      new DrizzlePropertyRepository(tx, ORG).loadProvisioning(propertyId),
    );
    expect(st).toMatchObject({ step: "room_types", attempts: 1 });
    expect(st?.refs.property).toBeDefined();
    const propertyCalls = fake.ledger.calls.filter((c) => c.op === "ensureProperty").length;
    st = await runProvisioning(d, { orgId: ORG, propertyId });
    expect(st.step).toBe("live");
    expect(st.lastError).toBeNull();
    // the resumed run did not re-create the property (PROV-3) and registered exactly one webhook (PROV-4)
    expect(fake.ledger.calls.filter((c) => c.op === "ensureProperty").length).toBe(propertyCalls);
    expect(fake.ledger.calls.filter((c) => c.op === "ensureWebhook").length).toBe(1);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((x) => x?.state_length === 730)).toBe(true);
    const [row] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ state: string; channex_property_id: string | null }>(
        tx,
        sql`select state, channex_property_id from property where id = ${propertyId}`,
      ),
    );
    expect(row).toMatchObject({ state: "syncing" });
    expect(row?.channex_property_id).toBeTruthy();
    const idMap = await asSystem(handle.db, ORG, (tx) =>
      new DrizzlePropertyRepository(tx, ORG).idMap(propertyId),
    );
    expect(idMap.roomTypes).toHaveLength(1);
    expect(idMap.ratePlans).toHaveLength(1);
    // the outbox carries the initial push; running it makes the property live
    const events = await withoutTenant(handle.db, (tx) =>
      drainOutbox(tx, { publish: async () => {} }, 10),
    );
    expect(events).toBeGreaterThanOrEqual(1);
    expect(await markLiveIfSynced(handle.db, ORG, propertyId)).toBe(false);
    await pushOnce();
    expect(await markLiveIfSynced(handle.db, ORG, propertyId)).toBe(true);
    expect(fake.ledger.ari.restrictions.get(`${idMap.ratePlans[0]!.remote}|2026-09-01`)?.rate).toBe(
      10000,
    );
    expect(await propertiesToProvision(handle.db)).toEqual([]);
  });
});

describe("rolling horizon (spec 06 §6.7)", () => {
  it("extends every live plan to the configured horizon copying last year's weekday", async () => {
    const r = await extendHorizons({ db: handle.db, clock, log, horizonDays: 45 });
    expect(r).toEqual({ plans: 1, cells: 15 });
    const cells = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ n: number; pending: number }>(
        tx,
        sql`select count(*)::int as n, count(*) filter (where sync_state = 'pending')::int as pending from rate_day where property_id = ${propertyId}`,
      ),
    );
    expect(cells[0]).toEqual({ n: 45, pending: 15 });
    const avail = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from availability_day where property_id = ${propertyId}`,
      ),
    );
    expect(avail[0]?.n).toBe(45);
    expect(await extendHorizons({ db: handle.db, clock, log, horizonDays: 45 })).toEqual({
      plans: 0,
      cells: 0,
    });
  });
});

describe("channel activation and health (CH-4, CH-6, CH-8, spec 07 §7.4)", () => {
  it("activates only when ready, re-pushes the horizon, pauses reversibly and reports readiness regressions", async () => {
    const connId = Id.next();
    const rp = (await asSystem(handle.db, ORG, (tx) =>
      new DrizzlePropertyRepository(tx, ORG).get(propertyId),
    ))!.ratePlans[0]!;
    await asSystem(handle.db, ORG, async (tx) => {
      const ch = new DrizzleChannelRepository(tx, ORG);
      await ch.insertConnection({
        id: connId,
        propertyId,
        adapterCode: "BookingCom",
        settings: { hotel_id: "1" },
      });
      await ch.updateConnection(connId, { state: "mapped" });
      await ch.replaceMappings(
        connId,
        [{ ratePlanId: rp.id, roomCode: "R1", rateCode: "RP1", occupancy: 2 }],
        () => Id.next(),
      );
    });
    const cd = { db: handle.db, provider: fake, clock, log };
    const r = await activateConnection(cd, ORG, connId, systemRunner(handle.db, ORG));
    expect(r.activated).toBe(true);
    let c = (await asSystem(handle.db, ORG, (tx) =>
      new DrizzleChannelRepository(tx, ORG).getConnection(connId),
    ))!;
    expect(c).toMatchObject({ state: "active", isActive: true });
    expect(c.channexChannelId).toBeTruthy();
    const pending = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from rate_day where property_id = ${propertyId} and sync_state = 'pending'`,
      ),
    );
    expect(pending[0]?.n).toBe(45);
    await pauseConnection(cd, ORG, connId, true, systemRunner(handle.db, ORG));
    c = (await asSystem(handle.db, ORG, (tx) =>
      new DrizzleChannelRepository(tx, ORG).getConnection(connId),
    ))!;
    expect(c.state).toBe("paused");
    await pauseConnection(cd, ORG, connId, false, systemRunner(handle.db, ORG));
    expect((await pollChannelHealth(cd)).checked).toBe(1);
    const notReady = new FakeProvider();
    notReady.checkReadiness = async () => ({
      ready: false,
      issues: ["room R1 has no rate mapped"],
    });
    const h = await pollChannelHealth({ ...cd, provider: notReady });
    expect(h).toEqual({ checked: 1, regressions: 1 });
    c = (await asSystem(handle.db, ORG, (tx) =>
      new DrizzleChannelRepository(tx, ORG).getConnection(connId),
    ))!;
    expect(c.state).toBe("error");
    const events = await asSystem(handle.db, ORG, (tx) =>
      new DrizzleChannelRepository(tx, ORG).listEvents({ connectionId: connId }),
    );
    expect(events[0]).toMatchObject({ type: "readiness_regression", severity: "p2" });
    expect(events[0]?.message).toContain("Chiado Studio");
    await pollChannelHealth(cd);
    c = (await asSystem(handle.db, ORG, (tx) =>
      new DrizzleChannelRepository(tx, ORG).getConnection(connId),
    ))!;
    expect(c.state).toBe("active");
    // a channel the provider switched off after activation is a regression too, named as such
    const switchedOff = new FakeProvider();
    switchedOff.checkReadiness = async () => ({ ready: true, issues: [], inactive: true });
    expect(await pollChannelHealth({ ...cd, provider: switchedOff })).toEqual({
      checked: 1,
      regressions: 1,
    });
    c = (await asSystem(handle.db, ORG, (tx) =>
      new DrizzleChannelRepository(tx, ORG).getConnection(connId),
    ))!;
    expect(c.state).toBe("error");
    expect(c.lastError).toBe("switched_off");
    await pollChannelHealth(cd);
  });
});

describe("one Airbnb listing, one property (spec 07 CH-5)", () => {
  it("refuses to activate a listing another live connection holds, before calling the provider", async () => {
    const rp = (await asSystem(handle.db, ORG, (tx) =>
      new DrizzlePropertyRepository(tx, ORG).get(propertyId),
    ))!.ratePlans[0]!;
    const live = Id.next();
    const dup = Id.next();
    await asSystem(handle.db, ORG, async (tx) => {
      const ch = new DrizzleChannelRepository(tx, ORG);
      for (const [id, state] of [
        [live, "active"],
        [dup, "mapped"],
      ] as const) {
        await ch.insertConnection({
          id,
          propertyId,
          adapterCode: "AirBNB",
          settings: { managedIn: "channex" },
        });
        await ch.updateConnection(id, { channexChannelId: "airbnb-account-1", state });
        await ch.replaceMappings(id, [{ ratePlanId: rp.id, roomCode: "L1", rateCode: "L1" }], () =>
          Id.next(),
        );
      }
    });
    const claims = await asSystem(handle.db, ORG, (tx) =>
      new DrizzleChannelRepository(tx, ORG).listingClaims("airbnb-account-1"),
    );
    // the live link comes first, whatever the order the connections were made in
    expect(claims.map((c) => [c.connectionId, c.state])).toEqual([
      [live, "active"],
      [dup, "mapped"],
    ]);
    const provider = new FakeProvider();
    let mapped = 0;
    provider.mapListing = async () => {
      mapped++;
      return { id: "m" };
    };
    await expect(
      activateConnection({ provider, clock, log }, ORG, dup, systemRunner(handle.db, ORG)),
    ).rejects.toThrow(/listing L1 is already linked to "Chiado Studio" \(active\)/);
    expect(mapped).toBe(0);
    // and the duplicate stays where it was: nothing half-activated
    const c = (await asSystem(handle.db, ORG, (tx) =>
      new DrizzleChannelRepository(tx, ORG).getConnection(dup),
    ))!;
    expect(c).toMatchObject({ state: "mapped", isActive: false });
    // tidy up: the other suites count this property's connections
    await asSystem(handle.db, ORG, (tx) =>
      rawRows(
        tx,
        sql`update channel_connection set archived_at = now(), state = 'removed' where id in (${live}, ${dup})`,
      ),
    );
  });
});

describe("channel state from the provider (docs: Webhook Collection, Channel API)", () => {
  const cd = () => ({ db: handle.db, provider: fake, clock, log });
  const webhook = async (event: string, payload: Record<string, unknown>, key: string) => {
    const stored = await asSystem(handle.db, ORG, (tx) =>
      storeInboundWebhook(tx, {
        orgId: ORG,
        propertyId,
        event,
        payload: { event, payload, property_id: "remote", timestamp: "2026-10-05T13:00:00Z" },
        dedupeKey: key,
      }),
    );
    return processWebhook(
      { db: handle.db, clock, log },
      {
        id: Id.next(),
        type: "webhook.received",
        orgId: ORG,
        aggregate: { kind: "property", id: propertyId as Id },
        payload: { webhookId: stored.id, propertyId, event },
        occurredAt: clock.now().toString(),
        dedupeKey: `webhook.received:${key}`,
      },
    );
  };
  const conn = async () =>
    (
      await asSystem(handle.db, ORG, (tx) =>
        new DrizzleChannelRepository(tx, ORG).listConnections(propertyId),
      )
    ).find((c) => c.adapterCode === "BookingCom")!;
  const events = async (type: string) =>
    (
      await asSystem(handle.db, ORG, (tx) =>
        new DrizzleChannelRepository(tx, ORG).listEvents({ propertyId, openOnly: true }),
      )
    ).filter((e) => e.type === type);

  it("a sync_error webhook becomes a P2 event naming the channel's reason", async () => {
    const c = await conn();
    expect(
      await webhook(
        "sync_error",
        {
          channel_id: c.channexChannelId,
          channel: "BookingCom",
          channel_name: "BookingCom - Test",
          error_type: "occupancy_exceeds_max_persons",
        },
        "sync-1",
      ),
    ).toBe("sync");
    const [e] = await events("sync_error");
    expect(e).toMatchObject({ severity: "p2", connectionId: c.id });
    expect(e?.message).toContain("occupancy_exceeds_max_persons");
  });

  it("deactivate_channel from the provider puts the connection in error; activate_channel recovers it", async () => {
    const before = await conn();
    await asSystem(handle.db, ORG, (tx) =>
      new DrizzleChannelRepository(tx, ORG).updateConnection(before.id, {
        state: "active",
        isActive: true,
        lastError: null,
      }),
    );
    await webhook(
      "deactivate_channel",
      { channel_id: before.channexChannelId, title: "BookingCom - Test", ota_name: "BookingCom" },
      "deact-1",
    );
    expect(await conn()).toMatchObject({
      state: "error",
      isActive: false,
      lastError: "Deactivated on the channel manager",
    });
    expect(await events("disconnect_channel")).toHaveLength(1);
    await webhook(
      "activate_channel",
      { channel_id: before.channexChannelId, title: "BookingCom - Test", ota_name: "BookingCom" },
      "act-1",
    );
    expect(await conn()).toMatchObject({ state: "active", isActive: true, lastError: null });
  });

  it("disconnect_channel and disconnect_listing are the provider's doing: P1, connection in error", async () => {
    clock.advance({ minutes: 1 }); // an event has the time of its notice
    const before = await conn();
    await asSystem(handle.db, ORG, (tx) =>
      new DrizzleChannelRepository(tx, ORG).updateConnection(before.id, {
        state: "active",
        isActive: true,
        lastError: null,
      }),
    );
    expect(
      await webhook(
        "disconnect_channel",
        { channel_id: before.channexChannelId, channel_name: "BookingCom - Test" },
        "disc-1",
      ),
    ).toBe("channel");
    expect(await conn()).toMatchObject({ state: "error", isActive: false });
    const [e] = await events("disconnect_channel");
    expect(e).toMatchObject({ severity: "p1", payload: { event: "disconnect_channel" } });
    // sync_warning and rate_error land as events too (docs: Webhook Collection); no state change
    await webhook(
      "rate_error",
      { channel_id: before.channexChannelId, error_type: "rate_below_minimum" },
      "rate-1",
    );
    await webhook("sync_warning", { channel_id: before.channexChannelId }, "warn-1");
    expect((await events("rate_error"))[0]).toMatchObject({ severity: "p2" });
    expect((await events("rate_error"))[0]?.message).toContain("rate_below_minimum");
    expect(await events("sync_warning")).toHaveLength(1);
    await webhook(
      "activate_channel",
      { channel_id: before.channexChannelId, title: "BookingCom - Test", ota_name: "BookingCom" },
      "act-2",
    );
    expect(await conn()).toMatchObject({ state: "active", isActive: true });
  });

  it("saving mappings replaces the provider's set as a whole (docs: PUT /channels/{id})", async () => {
    const c = await conn();
    const rp = (await asSystem(handle.db, ORG, (tx) =>
      new DrizzlePropertyRepository(tx, ORG).get(propertyId),
    ))!.ratePlans[0]!;
    await asSystem(handle.db, ORG, (tx) =>
      new DrizzleChannelRepository(tx, ORG).replaceMappings(
        c.id,
        [{ ratePlanId: rp.id, roomCode: "R1", rateCode: "RP1", occupancy: 1 }],
        () => Id.next(),
      ),
    );
    const r = await syncMappings(
      { provider: fake, clock, log },
      ORG,
      c.id,
      systemRunner(handle.db, ORG),
    );
    expect(r).toEqual({ pushed: true });
    const last = fake.ledger.channelUpdates.at(-1)!;
    expect(last.channelId).toBe(c.channexChannelId);
    expect(last.changes.mappings).toEqual([
      expect.objectContaining({ roomCode: "R1", rateCode: "RP1", occupancy: 1, primaryOcc: true }),
    ]);
  });

  it("removing a connection deactivates and then deletes it on the provider, freeing the hotel code", async () => {
    const id = Id.next();
    await asSystem(handle.db, ORG, async (tx) => {
      const ch = new DrizzleChannelRepository(tx, ORG);
      await ch.insertConnection({
        id,
        propertyId,
        adapterCode: "Expedia",
        settings: { hotel_id: "9" },
      });
      await ch.updateConnection(id, {
        state: "active",
        isActive: true,
        channexChannelId: "ch-expedia",
      });
    });
    await removeConnection({ provider: fake, clock, log }, ORG, id, systemRunner(handle.db, ORG));
    expect(fake.ledger.channelDeletes).toContain("ch-expedia");
    expect(
      (
        await asSystem(handle.db, ORG, (tx) =>
          new DrizzleChannelRepository(tx, ORG).listConnections(propertyId),
        )
      ).find((x) => x.id === id),
    ).toBeUndefined();
  });

  it("a channel the provider deleted is marked removed once by the health poll, not every five minutes", async () => {
    const c = await conn();
    fake.providerDeletedChannel(c.channexChannelId!);
    await pollChannelHealth(cd());
    await pollChannelHealth(cd());
    expect(await conn()).toMatchObject({ state: "error", isActive: false });
    expect((await conn()).lastError).toContain("no longer exists");
    expect(await events("channel_removed")).toHaveLength(1);
    // and the operator can still remove it here, although the provider answers 404
    await removeConnection({ provider: fake, clock, log }, ORG, c.id, systemRunner(handle.db, ORG));
    expect(await conn()).toBeUndefined();
  });
});

describe("removal warnings (docs: Webhook Collection, Channel API)", () => {
  it("a property_removal_warning webhook lands as a p1 event with the date on the property", async () => {
    const stored = await asSystem(handle.db, ORG, (tx) =>
      storeInboundWebhook(tx, {
        orgId: ORG,
        propertyId,
        event: "property_removal_warning",
        payload: {
          event: "property_removal_warning",
          payload: {
            live_feed_event_id: "9d1f9262-3260-4f96-9b58-1a4e0e6e3c5d",
            property_id: "remote",
            property_name: "Demo Hotel",
            days_left: 30,
            removal_date: "2026-11-04",
          },
          property_id: "remote",
          timestamp: "2026-10-05T13:00:00.000000Z",
        },
        dedupeKey: "removal-1",
      }),
    );
    const kind = await processWebhook(
      { db: handle.db, clock, log },
      {
        id: Id.next(),
        type: "webhook.received",
        orgId: ORG,
        aggregate: { kind: "property", id: propertyId as Id },
        payload: { webhookId: stored.id, propertyId, event: "property_removal_warning" },
        occurredAt: clock.now().toString(),
        dedupeKey: "webhook.received:removal-1",
      },
    );
    expect(kind).toBe("removal");
    const [row] = await asSystem(handle.db, ORG, (tx) =>
      rawRows<{ expected_removal_date: string | null }>(
        tx,
        sql`select expected_removal_date::text from property where id = ${propertyId}`,
      ),
    );
    expect(row?.expected_removal_date).toBe("2026-11-04");
    const events = await asSystem(handle.db, ORG, (tx) =>
      new DrizzleChannelRepository(tx, ORG).listEvents({ propertyId, openOnly: true }),
    );
    const warn = events.find((e) => e.type === "property_removal_warning");
    expect(warn).toMatchObject({ severity: "p1", connectionId: null });
    expect(warn?.message).toContain("2026-11-04");
    expect(warn?.message).toContain("Connect and activate a channel");
  });
});

describe("namesakes (spec 05 PROV-3)", () => {
  /** Another customer of this installation, with a property of that name. */
  async function customer(slug: string, title: string): Promise<{ org: string; id: string }> {
    const org = Id.next();
    await withoutTenant(handle.db, (tx) =>
      tx
        .insert(schema.organization)
        .values({ id: org, name: slug, slug, country: "PT", defaultCurrency: "EUR" }),
    );
    const created = await withTenant(handle.db, { orgId: org, actor }, (tx) =>
      createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, org),
          clock,
          orgId: org,
          horizonDays: 5,
          webhookCredentials: async () => ({ token: `tok-${slug}`, secretSealed: "s:secret" }),
        },
        { title, kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
      ),
    );
    if (!created.ok) throw created.error;
    return { org, id: created.value.property.id };
  }
  const remoteOf = (org: string, id: string) =>
    asSystem(handle.db, org, (tx) =>
      rawRows<{ remote: string }>(
        tx,
        sql`select channex_property_id as remote from property where id = ${id}`,
      ),
    ).then((r) => r[0]?.remote);

  it("two customers with a property of the same name never share one on the provider", async () => {
    const twin = await customer("p-jobs", "Chiado Studio");
    await runProvisioning({ ...deps, db: handle.db }, { orgId: twin.org, propertyId: twin.id });
    const mine = await remoteOf(ORG, propertyId);
    const theirs = await remoteOf(twin.org, twin.id);
    expect(theirs).toBeTruthy();
    expect(theirs).not.toBe(mine);
    // the question crosses tenants, the answer is yes or no
    await asSystem(handle.db, twin.org, async (tx) => {
      const repo = new DrizzlePropertyRepository(tx, twin.org);
      expect(await repo.remoteLinkedElsewhere(mine!, twin.id)).toBe(true);
      expect(await repo.remoteLinkedElsewhere(theirs!, twin.id)).toBe(false);
      expect(await repo.remoteLinkedElsewhere(theirs!, null)).toBe(true);
    });
    // and the database refuses the link whatever was asked before
    const link = (remote: string) =>
      asSystem(handle.db, twin.org, (tx) =>
        new DrizzlePropertyRepository(tx, twin.org).setRemoteIds({
          propertyId: { local: twin.id, remote },
        }),
      );
    await expect(link(mine!)).rejects.toThrow(RemotePropertyTaken);
    await link(theirs!);
    expect(await remoteOf(twin.org, twin.id)).toBe(theirs);
  });

  it("nor when both look in the same moment for what a lost answer left behind", async () => {
    const a = await customer("q-jobs", "Sea View");
    const b = await customer("r-jobs", "Sea View");
    // both had asked and neither heard back; one of that name is there, empty and nobody's
    for (const x of [a, b])
      await asSystem(handle.db, x.org, (tx) =>
        new DrizzlePropertyRepository(tx, x.org).saveProvisioning(x.id, {
          ...{ step: "property", attempts: 1, lastError: "no answer" },
          refs: { propertyAsked: clock.now().toString() },
        }),
      );
    const left = await fake.ensureProperty(
      { title: "Sea View", currency: "EUR", timezone: "Europe/Lisbon" },
      { dedupeKey: "left", requestId: "left" },
    );
    // both have heard that it is free before either of them has written it down
    const told: string[] = [];
    let open = (): void => undefined;
    const both = new Promise<void>((done) => {
      open = done;
    });
    const real = fake.ensureProperty.bind(fake);
    fake.ensureProperty = async (...args) => {
      const ref = await real(...args);
      told.push(ref.id);
      if (told.length === 2) open();
      await both;
      return ref;
    };
    try {
      await Promise.all(
        [a, b].map((x) =>
          runProvisioning({ ...deps, db: handle.db }, { orgId: x.org, propertyId: x.id }),
        ),
      );
    } finally {
      fake.ensureProperty = real;
    }
    expect(told.slice(0, 2)).toEqual([left.id, left.id]);
    const [ra, rb] = [await remoteOf(a.org, a.id), await remoteOf(b.org, b.id)];
    expect([ra, rb]).toContain(left.id);
    expect(ra).toBeTruthy();
    expect(rb).toBeTruthy();
    expect(ra).not.toBe(rb);
  });
});

describe("a calendar that was sent before (PROV-5)", () => {
  it("goes to a provider that does not know the property as a whole", async () => {
    const id = await newListing("Graça Attic", "Europe/Lisbon", 10);
    await asSystem(handle.db, ORG, async (tx) => {
      for (const table of [sql`rate_day`, sql`availability_day`])
        await tx.execute(sql`update ${table} set sync_state = 'synced' where property_id = ${id}`);
    });
    const st = await runProvisioning({ ...deps, db: handle.db }, { orgId: ORG, propertyId: id });
    expect(st).toMatchObject({ step: "live", lastError: null });
    expect(await nightsByState(id)).toEqual({ pending: 20 });
  });
});

describe("nights that are over (docs: ari, past dates)", () => {
  it("keep no listing from going live, and a resync leaves them alone", async () => {
    // midnight in Auckland has just been: its first night is the 2nd, wherever the server stands
    clock.set("2026-09-01T12:00:00Z");
    const id = await newListing("Ponsonby Villa", "Pacific/Auckland", 5);
    const live = () => markLiveIfSynced(handle.db, ORG, id);
    await runProvisioning({ ...deps, db: handle.db }, { orgId: ORG, propertyId: id });
    expect(await nightsByState(id)).toEqual({ pending: 10 });
    // the first push only gets through two days later, an hour after midnight over there
    clock.set("2026-09-03T13:00:00Z");
    await pushOnce(id, clock.today("Pacific/Auckland").toString());
    expect(await nightsByState(id)).toEqual({ past: 4, synced: 6 });
    expect(await live()).toBe(true);

    clock.set("2026-09-04T13:00:00Z");
    const marked = await asSystem(handle.db, ORG, (tx) =>
      markAllPending(tx, id, clock.now().epochMilliseconds),
    );
    expect(marked).toBe(4);
    expect(await nightsByState(id)).toEqual({ past: 4, synced: 2, pending: 4 });
  });
});
