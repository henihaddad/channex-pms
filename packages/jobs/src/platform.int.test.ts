import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import {
  createProperty,
  FakeBillingProvider,
  FakeClock,
  Id,
  QUOTA_EXEMPT,
  type BillingProvider,
  type DomainEvent,
  type Mailer,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  drainOutbox,
  enqueueOutbox,
  EXPORTED,
  DrizzleOperatorRepository,
  DrizzlePlatformRepository,
  DrizzlePropertyRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
} from "@pms/db";
import { createCrypto, createLogger, DEV_MASTER_KEY } from "@pms/runtime";
import { sendAccountMail } from "./account-mail.js";
import { queueAriPush } from "./ari-events.js";
import { integrationUsage } from "./integrations.js";
import { recomputeAvailability } from "./availability.js";
import {
  attachPaymentMethod,
  saveHostedCard,
  startCardSetup,
  choosePlan,
  closeBillingPeriods,
  compTenant,
  deliverPluginEvents,
  expireTrials,
  installPlugin,
  meterUsage,
  purgeOffboardedTenants,
  quotaFor,
  runDunning,
  runExports,
  transitionTenant,
  type PlatformDeps,
} from "./platform.js";
import { buildWorkerDeps, type WorkerWiring } from "./worker/runtime.js";

/**
 * M8 exit (spec 15, spec 12): metering bills the peak; a plan choice moves the tenant to
 * active; an invoice is built from usage the customer can see (BILL-2); a declined card
 * starts dunning and a billing outage changes nothing (BILL-1); dunning suspends after the
 * grace period and a suspended tenant still syncs (§12.3); quotas never touch connectivity
 * (QUOTA-1); plugin deliveries are signed, retried, and never sit on a connectivity queue;
 * the export bundle is complete and the purge leaves a tombstone.
 */
let handle: DbHandle;
const ORG = Id.next();
const USER = Id.next();
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-06-30T09:00:00Z");
const crypto = createCrypto(DEV_MASTER_KEY);
const billing = new FakeBillingProvider();
const mails: Array<Parameters<Mailer["send"]>[0]> = [];
const mailer: Mailer = {
  send: async (m) => {
    mails.push(m);
  },
};
/** What the worker does with the mails a job asked for. */
const deliverMails = async (): Promise<string[]> => {
  mails.length = 0;
  const asked: DomainEvent[] = [];
  await withoutTenant(handle.db, (tx) =>
    drainOutbox(tx, { publish: async (e) => void asked.push(e) }, 1_000),
  );
  for (const e of asked)
    if (e.type === "account.mail")
      await sendAccountMail(
        { db: handle.db, clock, crypto, mailer, appUrl: "https://pms.example" },
        e,
      );
  return mails.map((m) => m.template);
};
const received: Array<{ headers: Record<string, string>; body: string }> = [];
let pluginStatus = 200;
let deps: PlatformDeps;
let propertyId: string;
let roomTypeId: string;
const HOTEL = Id.next();
const HOTEL_RT = Id.next();
const run = <T>(fn: (tx: Parameters<Parameters<typeof asSystem>[2]>[0]) => Promise<T>) =>
  asSystem(handle.db, ORG, fn);
const repo = <T>(fn: (r: DrizzlePlatformRepository) => Promise<T>) =>
  run((tx) => fn(new DrizzlePlatformRepository(tx, ORG, crypto)));
const orgState = async () => (await repo((r) => r.orgState())).state;

beforeAll(async () => {
  handle = await createTestDb();
  deps = {
    db: handle.db,
    clock,
    crypto,
    log,
    billing,
    sellerCountry: "PT",
    fetchImpl: async (_url: string | URL | Request, init?: RequestInit) => {
      received.push({
        headers: Object.fromEntries(Object.entries(init?.headers ?? {})),
        body: typeof init?.body === "string" ? init.body : "",
      });
      return new Response("{}", { status: pluginStatus });
    },
  };
  await withoutTenant(handle.db, async (tx) => {
    await tx.insert(schema.organization).values({
      id: ORG,
      name: "Direct Co",
      slug: "direct-co",
      country: "PT",
      defaultCurrency: "EUR",
    });
    await tx.insert(schema.user).values({
      id: USER,
      email: "owner@example.com",
      name: "Mia",
      passwordHash: "x",
      locale: "en",
    });
    await tx.insert(schema.grant).values({
      id: Id.next(),
      orgId: ORG,
      subjectType: "user",
      subjectId: USER,
      roleKey: "org_owner",
      scopeType: "organization",
      scopeId: ORG,
    });
    await tx.insert(schema.orgMembership).values({ userId: USER, orgId: ORG });
  });
  const created = await withTenant(
    handle.db,
    { orgId: ORG, actor: { type: "system", id: "t" } },
    (tx) =>
      createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, ORG),
          clock,
          orgId: ORG,
          horizonDays: 40,
          webhookCredentials: async () => ({ token: "t", secretSealed: "s:x" }),
        },
        { title: "Flat", kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" },
      ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
  roomTypeId = created.value.roomTypes[0]!.id;
  await run((tx) => tx.update(schema.property).set({ state: "live" }));
  await run(async (tx) => {
    await tx.insert(schema.property).values({
      id: HOTEL,
      orgId: ORG,
      kind: "hotel",
      title: "Hotel",
      currency: "EUR",
      timezone: "UTC",
      state: "live",
    });
    await tx
      .insert(schema.roomType)
      .values({ id: HOTEL_RT, orgId: ORG, propertyId: HOTEL, title: "Double", countOfRooms: 0 });
  });
});
afterAll(() => handle.close());

describe("metering and plans (§12.5)", () => {
  it("meters active units nightly and bills the peak of the period from usage the customer can see", async () => {
    expect(await meterUsage(deps, ORG)).toBe(1);
    await run((tx) =>
      tx
        .update(schema.roomType)
        .set({ countOfRooms: 2 })
        .where(sql`id = ${HOTEL_RT}`),
    );
    clock.advance({ hours: 24 });
    await meterUsage(deps, ORG);
    await run((tx) =>
      tx
        .update(schema.roomType)
        .set({ countOfRooms: 1 })
        .where(sql`id = ${HOTEL_RT}`),
    );
    clock.advance({ hours: 24 });
    await meterUsage(deps, ORG);
    const usage = await repo((r) => r.usage("2026-06-01", "2026-08-01"));
    expect(usage.map((u) => u.activeUnits)).toEqual([1, 3, 2]);
    expect(await orgState()).toBe("trial");
    const chosen = await choosePlan(
      deps,
      ORG,
      {
        planKey: "growth",
        annual: false,
        addOns: [],
        billingEmail: "bill@example.com",
        billingName: "Direct Co",
        vatId: null,
        userId: USER,
      },
      run,
    );
    expect(chosen.periodTo).toBe("2026-08-02");
    expect(await orgState()).toBe("active");
    expect(billing.customers.size).toBe(1);
    await attachPaymentMethod(deps, ORG, "tok_visa_4242", run);
    const sub = await repo((r) => r.subscription());
    expect(sub?.paymentMethod?.last4).toBe("4242");
    expect(sub?.plan.key).toBe("growth");
  });

  it("QUOTA-1: connectivity is exempt whatever the overage; reports are not", async () => {
    await run((tx) =>
      tx
        .update(schema.roomType)
        .set({ countOfRooms: 5000 })
        .where(sql`id = ${HOTEL_RT}`),
    );
    for (const kind of QUOTA_EXEMPT)
      expect((await run((tx) => quotaFor(deps, tx, ORG, kind))).allow).toBe(true);
    expect(await run((tx) => quotaFor(deps, tx, ORG, "report"))).toMatchObject({ allow: false });
    await run((tx) =>
      tx
        .update(schema.roomType)
        .set({ countOfRooms: 1 })
        .where(sql`id = ${HOTEL_RT}`),
    );
  });

  it("closes the period with an explainable invoice; a billing outage leaves the tenant untouched (BILL-1)", async () => {
    // move the period end into the past
    await repo((r) => r.updateSubscription({ periodFrom: "2026-06-15", periodTo: "2026-07-02" }));
    clock.set("2026-07-02T03:00:00Z");
    billing.failNext = true;
    const r1 = await closeBillingPeriods(deps, ORG);
    expect(r1).toEqual({ invoiced: 1, failed: 0 });
    let inv = (await repo((r) => r.invoices()))[0]!;
    expect(inv.state).toBe("open");
    expect(inv.failureReason).toBe("billing provider unavailable");
    expect(await orgState()).toBe("past_due");
    // BILL-2: the draft on the invoice carries the peak and the tier lines
    expect((inv.draft as { peakUnits: number }).peakUnits).toBe(3);
    expect(inv.subtotalMinor).toBe(3 * 800);
    expect(inv.vatMinor).toBe(Math.round(3 * 800 * 0.23));
    const sub = await repo((r) => r.subscription());
    expect(sub?.periodFrom).toBe("2026-07-02");
    expect(sub?.periodTo).toBe("2026-08-02");
    expect(sub?.paymentFailedOn).toBe("2026-07-02");
    // the notice leaves once all of that is written, with the sum as people write it
    expect(await deliverMails()).toEqual(["billing_payment_failed"]);
    expect(mails[0]).toMatchObject({
      to: "bill@example.com",
      params: {
        amount: `€${(inv.totalMinor / 100).toFixed(2)}`,
        url: "https://pms.example/settings/billing",
      },
    });
    inv = (await repo((r) => r.invoices()))[0]!;
    expect(inv.periodFrom).toBe("2026-06-15");
  });

  it("dunning retries on days 3, 5, 7, then suspends; the suspended tenant still syncs (§12.3)", async () => {
    await repo((r) =>
      r.updateSubscription({
        paymentMethod: { methodRef: "pm_decline", brand: "visa", last4: "0002" },
      }),
    );
    billing.methods.set("cus_fake_" + ORG.slice(0, 8), {
      methodRef: "pm_decline",
      brand: "visa",
      last4: "0002",
    });
    clock.set("2026-07-05T03:00:00Z");
    expect(await runDunning(deps, ORG)).toMatchObject({
      retried: 1,
      recovered: 0,
      suspended: 0,
      notified: 1,
    });
    expect(await deliverMails()).toEqual(["billing_dunning"]);
    expect(mails[0]).toMatchObject({
      params: { attempt: "1", url: "https://pms.example/settings/billing" },
    });
    clock.set("2026-07-07T03:00:00Z");
    expect(await runDunning(deps, ORG)).toMatchObject({ retried: 1 });
    clock.set("2026-07-09T03:00:00Z");
    expect(await runDunning(deps, ORG)).toMatchObject({ retried: 1 });
    expect(await orgState()).toBe("past_due");
    clock.set("2026-07-20T03:00:00Z");
    expect(await runDunning(deps, ORG)).toMatchObject({ suspended: 0 });
    clock.set("2026-07-23T03:00:00Z");
    expect(await runDunning(deps, ORG)).toMatchObject({ suspended: 1 });
    expect(await orgState()).toBe("suspended");
    expect((await deliverMails()).at(-1)).toBe("billing_suspended");
    // sync keeps running: an availability change in a suspended org still queues its push
    await deliverMails();
    const before = await run((tx) =>
      rawRows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from outbox_event where type = 'ari.changed'`,
      ),
    );
    await run(async (tx) => {
      await recomputeAvailability(
        tx,
        ORG,
        roomTypeId,
        "2026-07-25",
        "2026-07-26",
        Date.now(),
        "test",
      );
      await queueAriPush(tx, ORG, propertyId, Date.now(), "test");
    });
    const after = await run((tx) =>
      rawRows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from outbox_event where type = 'ari.changed'`,
      ),
    );
    expect(Number(after[0]!.n)).toBeGreaterThan(Number(before[0]!.n));
    expect(
      await withoutTenant(handle.db, (tx) => new DrizzleOperatorRepository(tx).syncingOrgIds()),
    ).toContain(ORG);
    // a working card recovers: the open invoice is paid on attach and the tenant is active again
    billing.methods.set("cus_fake_" + ORG.slice(0, 8), {
      methodRef: "pm_visa",
      brand: "visa",
      last4: "4242",
    });
    await attachPaymentMethod(deps, ORG, "tok_visa_4242", run);
    expect(await orgState()).toBe("active");
    expect((await repo((r) => r.invoices()))[0]!.state).toBe("paid");
  });

  it("an operator grant of the complimentary plan makes the tenant active at zero, with no card and no dunning", async () => {
    // a tenant that fell out of its trial (expired) has no subscription and only billing access
    await run((tx) => tx.delete(schema.subscription));
    await run((tx) => tx.update(schema.organization).set({ state: "expired" }));
    clock.set("2026-08-10T09:00:00Z");
    const r = await compTenant(deps, ORG, { type: "user", id: USER }, run);
    expect(r).toEqual({ from: "expired", to: "active" });
    const sub = await repo((x) => x.subscription());
    expect(sub?.plan.key).toBe("complimentary");
    expect(sub?.plan.quotas.properties).toBeNull();
    expect(sub?.customerRef).toBeNull();
    expect(sub?.periodFrom).toBe("2026-08-10");
    expect(sub?.periodTo).toBe("2026-09-10");
    // the operator's tenant list prices the tenant from its plan and counts what is live
    const tenant = (
      await withoutTenant(handle.db, (tx) => new DrizzleOperatorRepository(tx).tenants(""))
    ).find((x) => x.id === ORG);
    expect(tenant).toMatchObject({
      planKey: "complimentary",
      planName: sub?.plan.name,
      planCurrency: sub?.plan.currency,
    });
    expect(tenant?.planTiers).toEqual(sub?.plan.tiers);
    expect(tenant?.liveProperties).toBeLessThanOrEqual(tenant?.properties ?? 0);
    expect(tenant?.channelConnections).toBeGreaterThanOrEqual(0);
    // and the integrations page can tell what this tenant uses
    const usage = await run((tx) => integrationUsage(tx));
    expect(usage).toEqual({
      channelConnections: expect.any(Number),
      calendarLinks: 0,
      bookingSites: expect.any(Number),
      rateImports: expect.any(Number),
      plugins: expect.any(Number),
      waysIn: expect.any(Number),
      assistants: 0,
    });
    // the period closes at zero: the invoice is paid without a provider call, nothing starts dunning
    const invoicesBefore = (await repo((x) => x.invoices())).length;
    clock.set("2026-09-11T03:00:00Z");
    expect(await closeBillingPeriods(deps, ORG)).toEqual({ invoiced: 1, failed: 0 });
    const invoices = await repo((x) => x.invoices());
    expect(invoices.length).toBe(invoicesBefore + 1);
    expect(invoices[0]).toMatchObject({ state: "paid", totalMinor: 0 });
    expect(await orgState()).toBe("active");
    expect((await repo((x) => x.subscription()))?.periodFrom).toBe("2026-09-10");
    // granting again is harmless: same plan, still active, period untouched
    expect(await compTenant(deps, ORG, { type: "user", id: USER }, run)).toBeNull();
    expect((await repo((x) => x.subscription()))?.periodFrom).toBe("2026-09-10");
  });
});

/** A processor that learns the customer at checkout and charges a saved method (Whop, ADR-0014). */
class HostedBilling implements BillingProvider {
  readonly kind = "hosted-test";
  readonly setups: Array<{ customerRef: string; orgId: string; returnUrl: string }> = [];
  readonly charges: Array<{ customerRef: string; paymentMethodRef?: string | null }> = [];
  recognizes(ref: string): boolean {
    return ref.startsWith("whop:") || ref.startsWith("mber_");
  }
  async ensureCustomer(input: { orgId: string }) {
    return { customerRef: `whop:${input.orgId}` };
  }
  async startCardSetup(customerRef: string, opts: { orgId: string; returnUrl: string }) {
    this.setups.push({ customerRef, ...opts });
    return { redirectUrl: "https://pay.example/setup" };
  }
  async attachPaymentMethod() {
    return { customerRef: "mber_1", methodRef: "payt_1", brand: "visa", last4: "1881" };
  }
  async charge(input: { customerRef: string; paymentMethodRef?: string | null }) {
    this.charges.push(input);
    return { invoiceRef: "pay_1", state: "paid" as const, pdfUrl: null };
  }
  async retry(invoiceRef: string) {
    return { invoiceRef, state: "paid" as const, pdfUrl: null };
  }
}

describe("changing processor (ADR-0014)", () => {
  it("a customer from the previous processor starts over here: new reference, the old card dropped, the new one charged", async () => {
    const hosted = new HostedBilling();
    const d = { ...deps, billing: hosted };
    // a tenant billed by Stripe before the move: its customer and card mean nothing to Whop
    await repo((r) =>
      r.updateSubscription({
        customerRef: "cus_StripeCustomer1",
        paymentMethod: { methodRef: "pm_card_old", brand: "visa", last4: "4242" },
      }),
    );
    expect(
      await startCardSetup(d, ORG, run, { returnUrl: "https://pms.example/settings/billing" }),
    ).toEqual({ redirectUrl: "https://pay.example/setup" });
    expect(hosted.setups).toEqual([
      {
        customerRef: `whop:${ORG}`,
        orgId: ORG,
        returnUrl: "https://pms.example/settings/billing",
        currency: "EUR",
      },
    ]);
    const switched = await repo((r) => r.subscription());
    expect(switched?.customerRef).toBe(`whop:${ORG}`);
    expect(switched?.paymentMethod).toBeNull();
    expect(await saveHostedCard(d, ORG, run)).toBe(true);
    const saved = await repo((r) => r.subscription());
    expect(saved?.customerRef).toBe("mber_1");
    expect(saved?.paymentMethod).toEqual({ methodRef: "payt_1", brand: "visa", last4: "1881" });
    for (const c of hosted.charges)
      expect(c).toMatchObject({ customerRef: "mber_1", paymentMethodRef: "payt_1" });
  });
});

describe("plugins (§12.7, ADR-0004)", () => {
  let secret: string;
  it("delivers only subscribed events, signed, after the install cursor; failures retry and open the breaker", async () => {
    const before = await run((tx) =>
      rawRows<{ n: number }>(tx, sql`select count(*)::int as n from outbox_event`),
    );
    const installed = await run((tx) =>
      installPlugin(deps, tx, ORG, {
        manifest: {
          key: "slack-notify",
          name: "Slack",
          version: "1.0.0",
          events: ["ari."],
          extensionPoints: ["notification_sink"],
          permissions: [],
          compatibleCore: ">=1",
        },
        endpointUrl: "https://plugin.example/hook",
        config: {},
        installedBy: USER,
      }),
    );
    secret = installed.secret;
    // mark the outbox as published (the publisher does this in production)
    clock.advance({ minutes: 1 });
    await run(async (tx) => {
      await queueAriPush(tx, ORG, propertyId, Date.parse(clock.now().toString()), "test");
      await tx.execute(
        sql`update outbox_event set published_at = ${clock.now().toString()} where published_at is null`,
      );
    });
    const r = await deliverPluginEvents(deps, ORG);
    expect(r.queued).toBeGreaterThanOrEqual(1);
    expect(r.delivered).toBe(r.queued);
    expect(Number(before[0]!.n)).toBeGreaterThanOrEqual(0);
    const d = received.at(-1)!;
    const expected =
      "v1=" +
      createHmac("sha256", secret)
        .update(`v1.${d.headers["x-pms-timestamp"]}.${d.body}`)
        .digest("hex");
    expect(d.headers["x-pms-signature"]).toBe(expected);
    expect(JSON.parse(d.body).type).toBe("ari.changed");
    // a failing endpoint: failed with backoff, dead after the policy, breaker open after five in a row
    pluginStatus = 503;
    for (let i = 0; i < 6; i++) {
      await run(async (tx) => {
        await queueAriPush(
          tx,
          ORG,
          propertyId,
          Date.parse(clock.now().toString()) + i,
          `fail${String(i)}`,
        );
        await tx.execute(
          sql`update outbox_event set published_at = ${clock.now().toString()} where published_at is null`,
        );
      });
      clock.advance({ minutes: 1 });
      await deliverPluginEvents(deps, ORG);
    }
    const plugin = (await repo((r) => r.plugins()))[0]!;
    expect(plugin.consecutiveFailures).toBeGreaterThanOrEqual(5);
    expect(plugin.breakerOpenUntil).not.toBeNull();
    const deliveries = await repo((r) => r.deliveries());
    expect(deliveries.some((x) => x.state === "failed")).toBe(true);
    pluginStatus = 200;
  });

  it("an event that goes out later than others of its time is delivered all the same, and none twice", async () => {
    clock.advance({ hours: 1 });
    const { id: pluginId } = await run((tx) =>
      installPlugin(deps, tx, ORG, {
        manifest: {
          key: "late-notify",
          name: "Late",
          version: "1.0.0",
          events: ["late."],
          extensionPoints: ["notification_sink"],
          permissions: [],
          compatibleCore: ">=1",
        },
        endpointUrl: "https://plugin.example/hook",
        config: {},
        installedBy: USER,
      }),
    );
    clock.advance({ minutes: 1 });
    /** Something happens now; the queue may be away and take the event only later. */
    const happens = (type: string) =>
      run((tx) =>
        enqueueOutbox(tx, {
          type,
          orgId: ORG,
          aggregate: { kind: "property", id: propertyId as Id },
          payload: {},
          occurredAt: clock.now().toString(),
          dedupeKey: type,
        }),
      );
    const goesOut = (type: string) =>
      run((tx) =>
        tx.execute(
          sql`update outbox_event set published_at = ${clock.now().toString()} where type = ${type}`,
        ),
      );
    const told = async () => {
      await deliverPluginEvents(deps, ORG);
      const all = await run((tx) =>
        rawRows<{ event_type: string }>(
          tx,
          sql`select event_type from plugin_delivery where plugin_id = ${pluginId} order by created_at, id`,
        ),
      );
      return all.map((d) => d.event_type);
    };

    await happens("late.first");
    await happens("late.second");
    await goesOut("late.second");
    expect(await told()).toEqual(["late.second"]);
    clock.advance({ minutes: 30 });
    await goesOut("late.first");
    expect(await told()).toEqual(["late.second", "late.first"]);
    clock.advance({ minutes: 1 }); // the last minutes are read again
    expect(await told()).toEqual(["late.second", "late.first"]);

    // in the run that finds it, also when time goes on while it runs, as it does outside of tests
    await happens("late.third");
    await goesOut("late.third");
    const now = () => {
      clock.advance({ milliseconds: 1 });
      return clock.now();
    };
    await deliverPluginEvents({ ...deps, clock: { now, today: (zone) => clock.today(zone) } }, ORG);
    const [third] = await run((tx) =>
      rawRows<{ state: string }>(
        tx,
        sql`select state from plugin_delivery where event_type = 'late.third'`,
      ),
    );
    expect(third?.state).toBe("delivered");
  });
});

describe("offboarding (§12.3)", () => {
  it("exports everything the tenant owns, readable for them and sealed here, for thirty days", async () => {
    const id = await repo((r) => r.requestExport(USER));
    expect(await runExports(deps, ORG)).toBe(1);
    const read = () => repo((r) => r.exportBundle(id, clock.now().toString()));
    const listed = async () =>
      (await repo((r) => r.exports(clock.now().toString()))).find((e) => e.id === id);
    const text = (await read())!;
    const bundle = JSON.parse(text) as {
      format: string;
      counts: Record<string, number>;
      tables: Record<string, unknown[]>;
    };
    expect(bundle.format).toBe("channex-pms-export/1");
    expect(bundle.counts.properties).toBe(2);
    expect(bundle.counts.audit_log).toBeGreaterThan(0);
    expect(Object.keys(bundle.tables)).toEqual([
      ...["organization", "team"],
      ...Object.keys(EXPORTED),
    ]);
    expect(bundle.tables.team).toEqual([
      {
        // the number is the one somebody with a link of their own is reached at (spec 02 RBAC-13)
        ...{ id: USER, name: "Mia", email: "owner@example.com", phone: null },
        roles: [{ role: "org_owner", scope: "organization", scope_id: ORG }],
      },
    ]);
    // it holds all there is about every guest: nobody reads it in the database
    const [row] = await run((tx) =>
      rawRows<{ bundle: string }>(tx, sql`select bundle from data_export where id = ${id}`),
    );
    expect(row?.bundle).toMatch(/^v1\./);
    expect(await listed()).toMatchObject({ state: "ready", bytes: Buffer.byteLength(text) });

    const start = clock.now().toString();
    clock.advance({ hours: 24 * 31 });
    expect(await read()).toBeNull();
    expect(await listed()).toMatchObject({ state: "expired" });
    clock.set(start);
  });

  it("closes an account with a way back, then purges it to a tombstone", async () => {
    const by = { type: "user" as const, id: USER };
    const before = await repo((r) => r.orgState());
    const charged = () =>
      withoutTenant(handle.db, (tx) => new DrizzleOperatorRepository(tx).syncingOrgIds());
    expect(before.closing).toBeNull();
    await deliverMails();
    await run((tx) => transitionTenant(deps, tx, ORG, "offboarding_requested", by));
    expect(await repo((r) => r.orgState())).toMatchObject({
      state: "offboarding",
      closing: { from: before.state, since: clock.now().toString() },
    });
    // neither metered nor charged from now on, and whoever owns it hears until when it can be kept
    expect(await charged()).not.toContain(ORG);
    expect(await deliverMails()).toEqual(["account_closing"]);
    const until = clock
      .now()
      .add({ hours: 24 * 30 })
      .toString()
      .slice(0, 10);
    expect(mails[0]).toMatchObject({
      to: "owner@example.com",
      params: { org: "Direct Co", by: "Mia", until, url: "https://pms.example/settings/billing" },
    });

    // somebody changes their mind: everything is back as it was, and nothing of the closing stays
    await run((tx) => transitionTenant(deps, tx, ORG, "stayed", by));
    expect(await repo((r) => r.orgState())).toEqual(before);
    expect(await charged()).toContain(ORG);
    expect(await run((tx) => transitionTenant(deps, tx, ORG, "stayed", by))).toBeNull();

    // closed again, for good: nothing is deleted a day too early
    await run((tx) => transitionTenant(deps, tx, ORG, "offboarding_requested", by));
    clock.advance({ hours: 24 * 29 });
    expect(await purgeOffboardedTenants(deps)).toBe(0);
    clock.advance({ hours: 24 * 2 });

    // its channels are let go first; one that does not answer is asked again the next night
    await run(async (tx) => {
      await tx
        .update(schema.property)
        .set({ channexPropertyId: "remote-hotel" })
        .where(sql`id = ${HOTEL}`);
      await tx.insert(schema.channelConnection).values({
        id: Id.next(),
        orgId: ORG,
        propertyId: HOTEL,
        adapterCode: "booking_com",
        state: "active",
        channexChannelId: "remote-channel",
      });
    });
    const fake = new FakeProvider({
      seed: 88,
      // every job tries an organization twice in one night
      rules: [{ op: "properties.delete", times: 2, fault: "outage" }],
    });
    const hosted = { ...deps, channelManager: fake };
    await expect(purgeOffboardedTenants(hosted)).rejects.toThrow("property remote-hotel");
    expect(await orgState()).toBe("offboarding");
    expect(fake.ledger.channelDeletes).toEqual(["remote-channel"]);
    expect(await purgeOffboardedTenants(hosted)).toBe(1);
    expect(fake.ledger.channelDeletes).toEqual(["remote-channel"]);
    expect(fake.ledger.propertyDeletes).toEqual(["remote-hotel"]);
    const [left] = await withoutTenant(handle.db, (tx) =>
      rawRows<{ n: number }>(
        tx,
        sql`select (select count(*) from property where org_id = ${ORG}) + (select count(*) from usage_record where org_id = ${ORG}) + (select count(*) from plugin where org_id = ${ORG}) as n`,
      ),
    );
    expect(Number(left!.n)).toBe(0);
    const [org] = await withoutTenant(handle.db, (tx) =>
      rawRows<{ name: string; archived_at: string | null }>(
        tx,
        sql`select name, archived_at from organization where id = ${ORG}`,
      ),
    );
    expect(org).toMatchObject({ name: "purged" });
    expect(org?.archived_at).not.toBeNull();
    const audit = await withoutTenant(handle.db, (tx) =>
      new DrizzleOperatorRepository(tx).operatorAudit(),
    );
    expect(audit.map((a) => a.action)).toContain("tenant:purged");
  });

  it("a channel manager that stays silent holds a deletion up for five nights, and the operator hears what is left", async () => {
    const GONE = Id.next();
    await withoutTenant(handle.db, async (tx) => {
      await tx.insert(schema.organization).values({
        ...{ id: GONE, name: "Gone", slug: "gone", country: "PT", defaultCurrency: "EUR" },
        state: "offboarding",
        settings: { closing: { from: "trial", since: clock.now().toString() } },
      });
      await tx.insert(schema.property).values({
        ...{ id: Id.next(), orgId: GONE, kind: "single_unit", title: "Loft", currency: "EUR" },
        ...{ timezone: "Europe/Lisbon", state: "live", channexPropertyId: "remote-loft" },
      });
    });
    const silent = new FakeProvider({
      seed: 89,
      rules: [{ op: "properties.delete", fault: "outage" }],
    });
    const hosted = { ...deps, channelManager: silent };
    clock.advance({ hours: 24 * 34 });
    await expect(purgeOffboardedTenants(hosted)).rejects.toThrow("property remote-loft");
    clock.advance({ hours: 24 * 2 });
    expect(await purgeOffboardedTenants(hosted)).toBe(1);
    const [row] = await withoutTenant(handle.db, (tx) =>
      rawRows<{ detail: Record<string, unknown> }>(
        tx,
        sql`select detail from operator_audit_log where org_id = ${GONE} and action = 'tenant:purged'`,
      ),
    );
    expect(row?.detail.leftAtChannelManager).toEqual(["property remote-loft"]);
  });

  it("on somebody's own server nothing is deleted at their channel manager", () => {
    const worker = { db: handle.db, provider: new FakeProvider({ seed: 90, rules: [] }) };
    const wired = (hosted: boolean) =>
      buildWorkerDeps({ ...worker, hosted } as unknown as WorkerWiring).platform;
    expect(wired(true).channelManager).toBe(worker.provider);
    expect(wired(false)).not.toHaveProperty("channelManager");
  });
});

describe("the end of a trial (§12.5)", () => {
  it("ends where plans are sold, and never on somebody's own installation", async () => {
    const TRYING = Id.next();
    const signedUp = Date.parse(clock.now().toString()) - 15 * 86_400_000;
    await withoutTenant(handle.db, (tx) =>
      tx.insert(schema.organization).values({
        id: TRYING,
        name: "Just Trying",
        slug: "just-trying",
        country: "PT",
        defaultCurrency: "EUR",
        createdAt: new Date(signedUp).toISOString(),
      }),
    );
    const state = async () =>
      (
        await asSystem(handle.db, TRYING, (tx) =>
          new DrizzlePlatformRepository(tx, TRYING, crypto).orgState(),
        )
      ).state;
    expect(await expireTrials({ ...deps, hosted: false })).toBe(0);
    expect(await state()).toBe("trial");
    expect(await expireTrials({ ...deps, hosted: true })).toBe(1);
    expect(await state()).toBe("expired");
  });
});
