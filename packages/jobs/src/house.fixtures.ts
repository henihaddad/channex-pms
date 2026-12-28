import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  directBookingChange,
  directBookingRevision,
  FakeClock,
  FakeLockProvider,
  Id,
  ingestProperty,
  type BookingRevisionPayload,
  type Crypto,
  type DomainEvent,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  drainOutbox,
  DrizzleAutopilotRepository,
  DrizzleMessagingRepository,
  DrizzlePropertyRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { applyDirectRevision } from "./booking-engine.js";
import { judgeCalendarsAgain } from "./calendar-links.js";
import { watchDoubleBookings } from "./double-bookings.js";
import { followBill } from "./instalments.js";
import { deriveAvailability } from "./worker/availability-derive.js";
import { syncThreads } from "./messaging.js";
import { issueCredential, replanForExtra, replanOperations } from "./operations.js";
import { tellOfBooking } from "./phone.js";
import { tellOfUnmappedBooking } from "./unmapped.js";

export interface Listing {
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
  unitId: string;
}

export const nightsOf = (from: string, to: string, minor: number): Record<string, number> => {
  const out: Record<string, number> = {};
  for (let d = Date.parse(from); d < Date.parse(to); d += 86_400_000)
    out[new Date(d).toISOString().slice(0, 10)] = minor;
  return out;
};

/**
 * An organisation with listings, a door lock and a channel, for the integration tests that
 * follow a stay: bookings made at the desk or by a channel, date changes, guests who write,
 * and the worker that carries out what waits in the outbox.
 */
export async function openTestHouse(slug: string) {
  const handle: DbHandle = await createTestDb();
  const ORG = Id.next();
  const MANAGER = Id.next();
  const log = createLogger({ level: "silent", service: "test" });
  const clock = new FakeClock("2026-10-01T09:00:00Z");
  const crypto: Crypto = {
    randomToken: () => randomBytes(8).toString("hex"),
    sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
    seal: async (p) => `${randomBytes(4).toString("hex")}:${p}`,
    open: async (p) => p.slice(p.indexOf(":") + 1),
  };
  const fake = new FakeProvider({ seed: 5, rules: [] });
  fake.nowSource = () => clock.now().toString();
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug, country: "PT", defaultCurrency: "EUR" });
    await tx.insert(schema.user).values({
      id: MANAGER,
      email: "ana@example.com",
      name: "Ana",
      passwordHash: "x",
      locale: "en",
    });
  });

  let lock = new FakeLockProvider(() => 0.42);
  let nth = 0;
  let at: Listing;

  const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
  const query = <T>(q: ReturnType<typeof sql>) => run((tx) => rawRows<T>(tx, q));
  const deps = () => ({ clock, crypto, lock, appUrl: "https://pms.example" });
  const messagingDeps = () => ({ db: handle.db, provider: fake, log, ...deps() });
  const inbox = <T>(fn: (r: DrizzleMessagingRepository) => Promise<T>) =>
    run((tx) => fn(new DrizzleMessagingRepository(tx, ORG, crypto)));
  const autopilot = <T>(fn: (r: DrizzleAutopilotRepository) => Promise<T>) =>
    run((tx) => fn(new DrizzleAutopilotRepository(tx, ORG, crypto)));

  /** The worker: everything that waits in the outbox goes where it belongs. */
  async function work(): Promise<DomainEvent[]> {
    const events: DomainEvent[] = [];
    for (;;) {
      const batch: DomainEvent[] = [];
      await withoutTenant(handle.db, (tx) =>
        drainOutbox(tx, { publish: async (e) => void batch.push(e) }, 500),
      );
      if (batch.length === 0) return events;
      events.push(...batch);
      for (const e of batch) {
        const d = { db: handle.db, clock, crypto, lock, log };
        if (e.type === "booking.revision_applied") {
          await deriveAvailability(handle.db, e, log, clock.now().epochMilliseconds);
          await tellOfBooking(d, e);
          await replanOperations(d, e);
          await judgeCalendarsAgain(d, e);
          await watchDoubleBookings(d, ORG);
          await followBill(d, e);
        }
        if (e.type === "booking.extra_agreed") await replanForExtra(d, e);
        if (e.type === "booking.unmapped") await tellOfUnmappedBooking(d, e);
      }
    }
  }

  /**
   * A home of its own, live and priced, which the helpers below then use. With `flats` it is a
   * building of that many alike, booked by kind.
   */
  async function newListing(
    o: { address?: Record<string, string>; timezone?: string; flats?: number } = {},
  ): Promise<Listing & { units: string[] }> {
    nth++;
    const created = await withTenant(
      handle.db,
      { orgId: ORG, actor: { type: "system", id: "t" } },
      (tx) =>
        createProperty(
          {
            repo: new DrizzlePropertyRepository(tx, ORG),
            clock,
            orgId: ORG,
            horizonDays: 60,
            webhookCredentials: async () => ({
              token: `tok-${slug}-${String(nth)}`,
              secretSealed: "s:x",
            }),
          },
          {
            title: `Chiado Loft ${String(nth)}`,
            kind: o.flats ? "multi_unit" : "single_unit",
            currency: "EUR",
            timezone: o.timezone ?? "Europe/Lisbon",
            ...(o.flats
              ? {
                  roomTypes: [
                    { title: "Flat", countOfRooms: o.flats, occAdults: 2, occChildren: 0 },
                  ],
                }
              : {}),
          },
        ),
    );
    if (!created.ok) throw created.error;
    at = {
      propertyId: created.value.property.id,
      roomTypeId: created.value.roomTypes[0]!.id,
      ratePlanId: created.value.ratePlans[0]!.id,
      unitId: created.value.units[0]!.id,
    };
    const listing = { ...at, units: created.value.units.map((u) => u.id) };
    await run(async (tx) => {
      await tx.update(schema.property).set({ state: "live" });
      if (o.address)
        await tx.execute(
          sql`update property set address = ${JSON.stringify(o.address)}::jsonb where id = ${at.propertyId}`,
        );
      await tx.execute(
        sql`update rate_day set values = jsonb_set(values, '{rate}', '10000') where rate_plan_id = ${at.ratePlanId}`,
      );
    });
    await work();
    return listing;
  }

  /** A booking made at the desk, with a door code. */
  async function direct(
    arrivalDate: string,
    departureDate: string,
    o: {
      language?: string;
      adults?: number;
      children?: number;
      code?: boolean;
      email?: string;
    } = {},
  ): Promise<string> {
    const nightly = nightsOf(arrivalDate, departureDate, 10_000);
    const rev = directBookingRevision(
      {
        bookingId: Id.next(),
        propertyId: at.propertyId,
        roomTypeId: at.roomTypeId,
        ratePlanId: at.ratePlanId,
        arrivalDate,
        departureDate,
        currency: "EUR",
        occupancy: { adults: o.adults ?? 2, children: o.children ?? 0, infants: 0 },
        customer: {
          name: "Marta",
          surname: "Reis",
          language: o.language ?? "en",
          ...(o.email ? { email: o.email } : {}),
        },
        source: "staff",
        nowIso: clock.now().toString(),
      },
      {
        ok: true,
        reasons: [],
        nightly,
        totalMinor: Object.values(nightly).reduce((a, b) => a + b, 0),
      },
    );
    if (!rev.ok) throw rev.error;
    const bookingId = await run(async (tx) => {
      const id = await applyDirectRevision(deps(), tx, ORG, rev.value, "test");
      if (o.code !== false)
        await issueCredential(deps(), tx, ORG, {
          propertyId: at.propertyId,
          bookingId: id,
          unitId: at.unitId,
          type: "smart_lock",
          arrivalDate,
          departureDate,
          issuedBy: "test",
        });
      return id;
    });
    await work();
    return bookingId;
  }

  async function ingest(): Promise<void> {
    await ingestProperty(
      {
        provider: fake,
        repo: new BookingRepositoryPerCall(handle.db, ORG, crypto),
        clock,
        orgId: ORG,
        log,
      },
      at.propertyId,
      { dedupeKey: `t:${Id.next()}`, requestId: "t" },
    );
  }

  /** A booking of a channel, as the feed brings it. */
  async function channel(arrivalDate: string, departureDate: string, otaName = "AirBNB") {
    const emitted = fake.emitBooking({
      propertyId: at.propertyId,
      roomTypeId: at.roomTypeId,
      ratePlanId: at.ratePlanId,
      arrivalDate,
      departureDate,
      days: nightsOf(arrivalDate, departureDate, 9_000),
      otaName,
    });
    await ingest();
    const [b] = await query<{ id: string }>(
      sql`select id from booking where channex_booking_id = ${emitted.bookingId}`,
    );
    return { id: b!.id, remote: emitted.bookingId };
  }

  /** A booking made here changes, as the reservation page does it. */
  async function change(
    bookingId: string,
    to: { status: "modified" | "cancelled"; arrivalDate: string; departureDate: string },
    by: string | null = null,
  ): Promise<void> {
    const [last] = await query<{ normalised: BookingRevisionPayload; n: number }>(
      sql`select normalised, (select count(*)::int from booking_revision where booking_id = ${bookingId}) as n
          from booking_revision where booking_id = ${bookingId} order by inserted_at desc limit 1`,
    );
    await run((tx) =>
      applyDirectRevision(
        deps(),
        tx,
        ORG,
        directBookingChange(
          { ...last!.normalised, raw: {} },
          {
            ...to,
            nightly: nightsOf(to.arrivalDate, to.departureDate, 10_000),
            nowIso: clock.now().toString(),
            sequence: last!.n + 1,
          },
        ),
        "test",
        by,
      ),
    );
  }

  /** The guest of a channel's booking writes. */
  async function writes(remote: string, body: string, provider: string, guestLanguage = "en") {
    await run((tx) =>
      tx.execute(
        sql`update property set channex_property_id = ${at.propertyId} where id = ${at.propertyId}`,
      ),
    );
    const sent = fake.emitGuestMessage({
      propertyId: at.propertyId,
      bookingId: remote,
      body,
      guestName: "Clara Holm",
      guestLanguage,
      provider,
    });
    await syncThreads(messagingDeps(), { orgId: ORG, propertyId: at.propertyId });
    const [t] = await query<{ id: string }>(
      sql`select id from message_thread where provider_thread_id = ${sent.threadId}`,
    );
    return t!.id;
  }

  /** What the guest of a stay was written, oldest first. */
  const messages = async (bookingId: string) =>
    (
      await query<{ body_enc: string; is_holding: boolean; author_type: string }>(
        sql`select m.body_enc, m.is_holding, m.author_type from message m join message_thread t on t.id = m.thread_id
            where t.booking_id = ${bookingId} and m.direction = 'outbound' order by m.sent_at, m.created_at`,
      )
    ).map((m) => ({ ...m, body: m.body_enc.slice(m.body_enc.indexOf(":") + 1) }));

  /** A message of the host's own that goes out by a rule, switched on. */
  async function rule(o: {
    trigger: Parameters<DrizzleMessagingRepository["saveRule"]>[0]["trigger"];
    body: string;
    offsetDays?: number;
    atLocalTime?: string;
    conditions?: Record<string, unknown>;
  }): Promise<string> {
    const name = `Rule ${Id.next()}`;
    return inbox(async (r) => {
      const templateId = await r.saveTemplate({
        name,
        category: "arrival",
        locale: "en",
        channelScope: null,
        body: o.body,
        warnings: [],
        createdBy: MANAGER,
      });
      const id = await r.saveRule({
        name,
        trigger: o.trigger,
        offsetDays: o.offsetDays ?? null,
        atLocalTime: o.atLocalTime ?? null,
        conditions: { propertyIds: [at.propertyId], ...o.conditions },
        templateId,
        quietFrom: null,
        quietTo: null,
        createdBy: MANAGER,
      });
      await r.setRuleEnabled(id, true);
      return id;
    });
  }

  return {
    handle,
    ORG,
    MANAGER,
    log,
    clock,
    crypto,
    fake,
    get lock() {
      return lock;
    },
    /** A lock nothing has been asked of yet. */
    freshLock: () => {
      lock = new FakeLockProvider(() => 0.42);
    },
    get at() {
      return at;
    },
    /** Which of several listings the helpers book in from now on. */
    use: (l: Listing) => {
      at = l;
    },
    run,
    query,
    deps,
    messagingDeps,
    inbox,
    autopilot,
    work,
    newListing,
    direct,
    ingest,
    channel,
    change,
    writes,
    messages,
    rule,
    notices: (events: readonly DomainEvent[]) =>
      events
        .filter((e) => e.type.startsWith("notify."))
        .map((e) => e.payload as { kind: string; params?: Record<string, string> }),
    close: () => handle.close(),
  };
}
export type TestHouse = Awaited<ReturnType<typeof openTestHouse>>;
