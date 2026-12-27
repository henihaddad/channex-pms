import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  DEFAULT_AUTOPILOT,
  DEFAULT_STAY_OFFERS,
  directBookingChange,
  directBookingRevision,
  FakeClock,
  FakeLockProvider,
  Id,
  ingestProperty,
  type BookingRevisionPayload,
  type Crypto,
  type DomainEvent,
  type StayOffer,
  type StayOfferKind,
  type StayOfferSettings,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  drainOutbox,
  DrizzleAutopilotRepository,
  DrizzleBookingEngineRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  DrizzlePropertyRepository,
  DrizzleStayExtraRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type StayExtraRow,
  type Tx,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { runAutopilot } from "./autopilot.js";
import { applyDirectRevision, guestPortal } from "./booking-engine.js";
import { runAutomation, syncThreads } from "./messaging.js";
import { issueCredential, replanForExtra, replanOperations } from "./operations.js";
import {
  answerStayExtra,
  cancelStayExtra,
  orderStayExtra,
  StayExtraError,
  withdrawStayExtra,
  type OrderInput,
} from "./upsells.js";
import { openRequests, sampleStay, stayExtras } from "./stay-offers.js";

/**
 * Spec 10 §10.5a: an early check-in, a late check-out or another night is agreed only when it
 * can be kept, and once it is agreed the bill, the calendar, the door code and the clean say
 * the same. What the stay no longer has room for falls away again.
 */
let handle: DbHandle;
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
let lock = new FakeLockProvider(() => 0.42);
let propertyId: string;
let roomTypeId: string;
let ratePlanId: string;
let unitId: string;

const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
const query = <T>(q: ReturnType<typeof sql>) => run((tx) => rawRows<T>(tx, q));
const deps = () => ({ clock, crypto, lock });
const ON: StayOfferSettings = {
  ...DEFAULT_STAY_OFFERS,
  early: { ...DEFAULT_STAY_OFFERS.early, mode: "instant" },
  late: { ...DEFAULT_STAY_OFFERS.late, mode: "ask" },
  night: { ...DEFAULT_STAY_OFFERS.night, mode: "instant" },
};
const settings = (s: StayOfferSettings = ON) =>
  run((tx) => new DrizzleStayExtraRepository(tx, ORG, crypto).saveSettings(null, s, MANAGER));

const order = (input: Omit<OrderInput, "source"> & { source?: OrderInput["source"] }) =>
  run((tx) => orderStayExtra(deps(), tx, ORG, { source: "guest", ...input }));
const extra = (id: string) =>
  run((tx) => new DrizzleStayExtraRepository(tx, ORG, crypto).get(id)) as Promise<StayExtraRow>;
const offer = async (bookingId: string, kind: StayOfferKind): Promise<StayOffer> =>
  (await run((tx) => stayExtras(deps(), tx, ORG, bookingId)))!.offers.find((o) => o.kind === kind)!;
const refused = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof StayExtraError) return e.code;
    throw e;
  }
  return "went through";
};

const available = async (date: string): Promise<number> => {
  const [r] = await query<{ available: number }>(
    sql`select available from availability_day where room_type_id = ${roomTypeId} and date = ${date}`,
  );
  return Number(r?.available ?? -1);
};
const bill = async (bookingId: string) =>
  (
    await query<{ kind: string; description: string; minor: string }>(
      sql`select l.kind, l.description, l.amount_minor as minor from folio_line l join folio f on f.id = l.folio_id
          where f.booking_id = ${bookingId} order by l.created_at, l.id`,
    )
  ).map((l) => [l.kind, l.description, Number(l.minor)]);
const code = async (bookingId: string) =>
  query<{ from: string; to: string; value: string }>(
    sql`select to_char(valid_from at time zone 'Europe/Lisbon', 'YYYY-MM-DD HH24:MI') as from,
          to_char(valid_to at time zone 'Europe/Lisbon', 'YYYY-MM-DD HH24:MI') as to, value_masked as value
        from access_credential where booking_id = ${bookingId} and revoked_at is null`,
  );
const cleans = () =>
  query<{ date: string; type: string; from: string; to: string }>(
    sql`select date::text, type, window_from as from, window_to as to from turnover_task
        where property_id = ${propertyId} and state <> 'cancelled' order by date, type`,
  );
const messages = async (bookingId: string) =>
  (
    await query<{ body_enc: string; is_holding: boolean; author_type: string }>(
      sql`select m.body_enc, m.is_holding, m.author_type from message m join message_thread t on t.id = m.thread_id
          where t.booking_id = ${bookingId} and m.direction = 'outbound' order by m.sent_at, m.created_at`,
    )
  ).map((m) => ({ ...m, body: m.body_enc.slice(m.body_enc.indexOf(":") + 1) }));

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
      if (e.type === "booking.revision_applied") await replanOperations(d, e);
      if (e.type === "booking.extra_agreed") await replanForExtra(d, e);
    }
  }
}
const notices = (events: DomainEvent[]) =>
  events.filter((e) => e.type.startsWith("notify.")).map((e) => e.payload as { kind: string });

const nightsOf = (from: string, to: string, minor: number): Record<string, number> => {
  const out: Record<string, number> = {};
  for (let d = Date.parse(from); d < Date.parse(to); d += 86_400_000)
    out[new Date(d).toISOString().slice(0, 10)] = minor;
  return out;
};

/** A booking made at the desk, with a door code. */
async function direct(arrivalDate: string, departureDate: string, language = "en") {
  const nightly = nightsOf(arrivalDate, departureDate, 10_000);
  const rev = directBookingRevision(
    {
      bookingId: Id.next(),
      propertyId,
      roomTypeId,
      ratePlanId,
      arrivalDate,
      departureDate,
      currency: "EUR",
      occupancy: { adults: 2, children: 0, infants: 0 },
      customer: { name: "Marta", surname: "Reis", language },
      source: "staff",
      nowIso: clock.now().toString(),
    },
    { ok: true, reasons: [], nightly, totalMinor: Object.values(nightly).reduce((a, b) => a + b) },
  );
  if (!rev.ok) throw rev.error;
  const bookingId = await run(async (tx) => {
    const id = await applyDirectRevision(deps(), tx, ORG, rev.value, "test");
    await issueCredential(deps(), tx, ORG, {
      propertyId,
      bookingId: id,
      unitId,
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
    propertyId,
    { dedupeKey: `t:${Id.next()}`, requestId: "t" },
  );
}

/** A booking of a channel, as the feed brings it. */
async function channel(arrivalDate: string, departureDate: string, otaName = "AirBNB") {
  const emitted = fake.emitBooking({
    propertyId,
    roomTypeId,
    ratePlanId,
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

/** The dates of a booking made here change, as the reservation page does it. */
async function move(bookingId: string, arrivalDate: string, departureDate: string) {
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
          status: "modified",
          arrivalDate,
          departureDate,
          nightly: nightsOf(arrivalDate, departureDate, 10_000),
          nowIso: clock.now().toString(),
          sequence: last!.n + 1,
        },
      ),
      "test",
    ),
  );
}

beforeAll(async () => {
  handle = await createTestDb();
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-ups", country: "PT", defaultCurrency: "EUR" });
    await tx.insert(schema.user).values({
      id: MANAGER,
      email: "ana@example.com",
      name: "Ana",
      passwordHash: "x",
      locale: "en",
    });
  });
});
afterAll(() => handle.close());

/** Every test has a home of its own, so no stay of another test is next door. */
let nth = 0;
beforeEach(async () => {
  clock.set("2026-10-01T09:00:00Z");
  lock = new FakeLockProvider(() => 0.42);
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
            token: `tok-ups-${String(nth)}`,
            secretSealed: "s:x",
          }),
        },
        {
          title: `Chiado Loft ${String(nth)}`,
          kind: "single_unit",
          currency: "EUR",
          timezone: "Europe/Lisbon",
        },
      ),
  );
  if (!created.ok) throw created.error;
  propertyId = created.value.property.id;
  roomTypeId = created.value.roomTypes[0]!.id;
  ratePlanId = created.value.ratePlans[0]!.id;
  unitId = created.value.units[0]!.id;
  await run(async (tx) => {
    await tx.update(schema.property).set({ state: "live" });
    await tx.execute(
      sql`update rate_day set values = jsonb_set(values, '{rate}', '10000') where rate_plan_id = ${ratePlanId}`,
    );
  });
  await settings();
  await work();
});

describe("a time that is agreed at once", () => {
  it("is on the bill, in the code and in the clean, and nobody can book the night in the way", async () => {
    clock.set("2026-10-09T08:00:00Z");
    const stay = await direct("2026-10-10", "2026-10-13");
    expect(await code(stay)).toMatchObject([{ from: "2026-10-10 14:00", to: "2026-10-13 12:00" }]);

    const o = await offer(stay, "early_check_in");
    if (o.state !== "open" || o.kind === "extra_night") throw new Error("open");
    // the night before is still for sale, and a guest who takes it leaves at 11:00
    expect(o.options.map((x) => [x.time, x.minor, x.closesNight])).toEqual([
      ["14:00", 1_000, false],
      ["13:00", 2_000, false],
      ["12:00", 3_000, true],
      ["11:00", 4_000, true],
    ]);

    const { id, state } = await order({
      bookingId: stay,
      wish: { kind: "early_check_in", time: "12:00" },
    });
    expect(state).toBe("confirmed");
    expect(await bill(stay)).toEqual([["extra", "Early check-in, 12:00", 3_000]]);
    expect(await available("2026-10-09")).toBe(0);
    // the same code, two hours earlier
    expect(await code(stay)).toEqual([
      { from: "2026-10-10 11:00", to: "2026-10-13 12:00", value: expect.any(String) as string },
    ]);
    expect(lock.moved).toHaveLength(1);
    expect(lock.issued).toHaveLength(1);
    const [told] = await messages(stay);
    expect(told).toMatchObject({ author_type: "automation", is_holding: true });
    expect(told!.body).toBe(
      "Hi Marta,\n\nYour early check-in is confirmed: you can arrive from 12:00 (12 pm) on Saturday 10 October. €30 is added to your bill.",
    );
    const events = await work();
    expect(notices(events)).toMatchObject([
      {
        kind: "extra_agreed",
        propertyId,
        params: { what: "early_check_in", detail: "12:00 (12 pm), Saturday 10 October · €30" },
      },
    ]);
    expect(JSON.stringify(events)).not.toContain("Marta");
    expect(events.filter((e) => e.type === "message.deliver")).toHaveLength(1);

    // agreed once: a second one is refused, and the page shows what was agreed
    expect(
      await refused(order({ bookingId: stay, wish: { kind: "early_check_in", time: "13:00" } })),
    ).toBe("already");
    expect(await extra(id)).toMatchObject({ state: "confirmed", time: "12:00", closesNight: true });
  });

  it("makes room for the neighbours: hours one guest took are not offered to the next", async () => {
    clock.set("2026-10-12T08:00:00Z");
    const first = await direct("2026-10-10", "2026-10-13");
    const second = await direct("2026-10-13", "2026-10-15");
    expect(await cleans()).toMatchObject([
      { date: "2026-10-13", type: "changeover", from: "11:00", to: "14:30" },
      { date: "2026-10-15", type: "departure" },
    ]);
    const o = await offer(second, "early_check_in");
    expect(o.state === "open" && o.options.map((x) => ("time" in x ? x.time : ""))).toEqual([
      "14:00",
      "13:00",
    ]);
    await order({ bookingId: second, wish: { kind: "early_check_in", time: "14:00" } });
    await work();
    expect((await cleans())[0]).toMatchObject({ date: "2026-10-13", from: "11:00", to: "13:30" });
    // the clean takes two hours, so the first guest can stay until noon and not a minute more
    const late = await offer(first, "late_check_out");
    expect(late.state === "open" && late.options.map((x) => ("time" in x ? x.time : ""))).toEqual([
      "12:00",
    ]);
    expect(
      await refused(order({ bookingId: first, wish: { kind: "late_check_out", time: "13:00" } })),
    ).toBe("not_offered");
  });
});

describe("a time the host has to agree to", () => {
  it("waits, then keeps the price the guest saw", async () => {
    clock.set("2026-10-12T08:00:00Z");
    const stay = await direct("2026-10-10", "2026-10-13", "fr");
    const { id, state } = await order({
      bookingId: stay,
      wish: { kind: "late_check_out", time: "13:00" },
    });
    expect(state).toBe("requested");
    expect(await bill(stay)).toEqual([]);
    expect(await messages(stay)).toEqual([]);
    expect(notices(await work())).toMatchObject([{ kind: "extra_requested" }]);

    // the guest thinks again: the newer wish replaces the older one
    const second = await order({
      bookingId: stay,
      wish: { kind: "late_check_out", time: "12:00" },
    });
    expect((await extra(id)).state).toBe("withdrawn");
    // the host makes it dearer in the meantime
    await settings({ ...ON, late: { ...ON.late, price: { kind: "share", bps: 3_000 } } });
    const answered = await run((tx) =>
      answerStayExtra(deps(), tx, ORG, { id: second.id, yes: true, userId: MANAGER }),
    );
    expect(answered).toMatchObject({
      state: "confirmed",
      amountMinor: 1_000,
      decidedByName: "Ana",
    });
    expect(await bill(stay)).toEqual([["extra", "Late check-out, 12:00", 1_000]]);
    expect(await code(stay)).toMatchObject([{ to: "2026-10-13 13:00" }]);
    const [told] = await messages(stay);
    expect(told!.author_type).toBe("staff");
    expect(told!.body).toContain(
      "Votre départ tardif est confirmé : vous pouvez rester jusqu'à 12:00 le mardi 13 octobre.",
    );
    expect(
      await refused(run((tx) => answerStayExtra(deps(), tx, ORG, { id: second.id, yes: false }))),
    ).toBe("answered");
  });

  it("a no is a no in the guest's language, and a wish can be taken back", async () => {
    clock.set("2026-10-12T08:00:00Z");
    const stay = await direct("2026-10-10", "2026-10-13", "pt");
    const a = await order({ bookingId: stay, wish: { kind: "late_check_out", time: "13:00" } });
    await run((tx) => answerStayExtra(deps(), tx, ORG, { id: a.id, yes: false, userId: MANAGER }));
    expect((await extra(a.id)).state).toBe("declined");
    expect((await messages(stay))[0]!.body).toContain(
      "Infelizmente, uma saída tardia não é possível nesta estadia.",
    );
    expect(await bill(stay)).toEqual([]);

    const b = await order({ bookingId: stay, wish: { kind: "late_check_out", time: "12:00" } });
    const other = await direct("2026-10-20", "2026-10-22");
    // nobody takes back what somebody else asked for
    expect(await refused(run((tx) => withdrawStayExtra(deps(), tx, ORG, other, b.id)))).toBe(
      "not_found",
    );
    await run((tx) => withdrawStayExtra(deps(), tx, ORG, stay, b.id));
    expect((await extra(b.id)).state).toBe("withdrawn");
  });

  it("a yes that came too late is refused: somebody booked the next night in between", async () => {
    clock.set("2026-10-12T08:00:00Z");
    const stay = await direct("2026-10-10", "2026-10-13");
    const { id } = await order({
      bookingId: stay,
      wish: { kind: "late_check_out", time: "15:00" },
    });
    const waiting = () => run((tx) => openRequests(deps(), tx, ORG));
    expect(await waiting()).toMatchObject([{ order: { id }, possible: true, why: null }]);
    await channel("2026-10-13", "2026-10-15");
    await work();
    expect(await refused(run((tx) => answerStayExtra(deps(), tx, ORG, { id, yes: true })))).toBe(
      "not_offered",
    );
    expect((await extra(id)).state).toBe("requested");
    // the host is told before they press yes, with the hours that would still do
    expect(await waiting()).toMatchObject([
      { order: { id }, possible: false, why: null, others: ["12:00", "13:00"] },
    ]);
    await settings({ ...ON, cleanMinutes: 240 });
    expect(await waiting()).toMatchObject([
      { possible: false, why: { kind: "guests_arrive", at: "15:00", latest: "11:00" }, others: [] },
    ]);
    expect(await run((tx) => openRequests(deps(), tx, ORG, Id.next()))).toEqual([]);
  });
});

describe("another night", () => {
  it("lengthens a booking made here: same code, later clean, taxes on the bill", async () => {
    await run((tx) =>
      new DrizzleBookingEngineRepository(tx, ORG, crypto).saveSettings(propertyId, {
        taxes: { vatBps: 1_000, cityTaxPerPersonNightMinor: 200, cityTaxMaxNights: 7 },
      }),
    );
    clock.set("2026-10-11T08:00:00Z");
    const stay = await direct("2026-10-10", "2026-10-13");
    const o = await offer(stay, "extra_night");
    if (o.state !== "open" || o.kind !== "extra_night") throw new Error("open");
    expect(o.options[0]).toEqual({
      side: "after",
      nights: 1,
      arrivalDate: "2026-10-10",
      departureDate: "2026-10-14",
      minor: 8_500 + 850 + 400,
      vatMinor: 850,
      cityTaxMinor: 400,
      fullMinor: 10_000 + 1_000 + 400,
      nightly: { "2026-10-13": 8_500 },
    });
    const before = (await code(stay))[0]!.value;
    const { state } = await order({
      bookingId: stay,
      wish: { kind: "extra_night", side: "after", nights: 1 },
    });
    expect(state).toBe("confirmed");
    const [b] = await query<{ departure: string; total: string }>(
      sql`select departure_date::text as departure, total_amount_minor as total from booking where id = ${stay}`,
    );
    expect(b).toMatchObject({ departure: "2026-10-14" });
    expect(Number(b!.total)).toBe(38_500);
    expect(await bill(stay)).toEqual([
      ["tax", "VAT", 850],
      ["tourist_tax", "City tax", 400],
    ]);
    await work();
    expect(await available("2026-10-13")).toBe(0);
    expect(await code(stay)).toEqual([
      { from: "2026-10-10 14:00", to: "2026-10-14 12:00", value: before },
    ]);
    expect(lock.revoked).toEqual([]);
    expect((await cleans()).map((c) => c.date)).toEqual(["2026-10-14"]);
    expect((await messages(stay))[0]!.body).toContain(
      "Your stay is longer now: Saturday 10 October to Wednesday 14 October. €97.50 is added to your bill.",
    );
  });

  it("is only asked for on a channel's booking, and the channel's own change is the yes", async () => {
    clock.set("2026-10-11T08:00:00Z");
    const stay = await channel("2026-10-10", "2026-10-13");
    await work();
    const o = await offer(stay.id, "extra_night");
    expect(o).toMatchObject({ state: "open", ask: true, channel: "AirBNB" });
    const { id, state } = await order({
      bookingId: stay.id,
      wish: { kind: "extra_night", side: "after", nights: 2 },
    });
    expect(state).toBe("requested");
    await run((tx) => answerStayExtra(deps(), tx, ORG, { id, yes: true, userId: MANAGER }));
    // nothing is changed here, and the price is not promised twice
    const dates = () =>
      query<{ departure: string }>(
        sql`select departure_date::text as departure from booking where id = ${stay.id}`,
      );
    expect(await dates()).toEqual([{ departure: "2026-10-13" }]);
    expect((await messages(stay.id))[0]!.body).toContain(
      "We will send you the new dates on Airbnb; please accept them there.",
    );
    // the one thing nobody else will do, until the channel brings the longer stay
    const toChange = () =>
      run((tx) => new DrizzleStayExtraRepository(tx, ORG, crypto).toChangeOnChannel("2026-10-11"));
    expect((await toChange()).map((x) => x.id)).toEqual([id]);

    const second = await order({
      bookingId: stay.id,
      wish: { kind: "extra_night", side: "after", nights: 1 },
    });
    fake.modifyBooking(stay.remote, {
      departureDate: "2026-10-14",
      days: nightsOf("2026-10-10", "2026-10-14", 9_000),
    });
    await ingest();
    await work();
    expect(await dates()).toEqual([{ departure: "2026-10-14" }]);
    expect((await extra(second.id)).state).toBe("confirmed");
    expect(await toChange()).toEqual([]);
  });
});

describe("when the stay changes afterwards", () => {
  it("an agreed time falls away with its price and its closed night, and the team hears it", async () => {
    clock.set("2026-10-09T08:00:00Z");
    const stay = await direct("2026-10-10", "2026-10-13");
    const { id } = await order({
      bookingId: stay,
      wish: { kind: "early_check_in", time: "11:00" },
    });
    await work();
    expect(await available("2026-10-09")).toBe(0);
    await move(stay, "2026-10-11", "2026-10-13");
    const events = await work();
    expect((await extra(id)).state).toBe("lapsed");
    expect(await available("2026-10-09")).toBe(1);
    expect(await bill(stay)).toEqual([
      ["extra", "Early check-in, 11:00", 4_000],
      ["extra", "Early check-in, 11:00: cancelled", -4_000],
    ]);
    expect(notices(events)).toMatchObject([
      { kind: "extra_lapsed", params: { what: "early_check_in" } },
    ]);
    // a stay that moved gets a new code, for its new hours
    expect(await code(stay)).toMatchObject([{ from: "2026-10-11 14:00", to: "2026-10-13 12:00" }]);
  });

  it("a cancelled stay leaves nothing behind", async () => {
    clock.set("2026-10-09T08:00:00Z");
    const stay = await channel("2026-10-10", "2026-10-13", "Booking.com");
    await work();
    await order({ bookingId: stay.id, wish: { kind: "early_check_in", time: "11:00" } });
    const asked = await order({
      bookingId: stay.id,
      wish: { kind: "extra_night", side: "after", nights: 1 },
    });
    fake.cancelBooking(stay.remote);
    await ingest();
    const events = await work();
    expect((await extra(asked.id)).state).toBe("lapsed");
    expect(await available("2026-10-09")).toBe(1);
    expect((await bill(stay.id)).reduce((a, [, , m]) => a + Number(m), 0)).toBe(0);
    // the cancellation is its own news; what was agreed with it is not a second one
    expect(notices(events).map((n) => n.kind)).not.toContain("extra_lapsed");
  });

  it("says out loud, once, when a channel sold the night that promised hours needed", async () => {
    clock.set("2026-10-12T08:00:00Z");
    const stay = await direct("2026-10-10", "2026-10-13");
    const a = await order({ bookingId: stay, wish: { kind: "late_check_out", time: "15:00" } });
    await run((tx) => answerStayExtra(deps(), tx, ORG, { id: a.id, yes: true, userId: MANAGER }));
    await work();
    expect(await available("2026-10-13")).toBe(0);
    // the channel had not heard yet
    await channel("2026-10-13", "2026-10-15");
    const clash = notices(await work()).filter((n) => n.kind === "extra_clash");
    expect(clash).toMatchObject([
      { params: { date: "2026-10-13", leaves: "15:00", arrives: "15:00" } },
    ]);
    // planned again for another reason: not a second mail
    await run((tx) =>
      new DrizzleOperationsRepository(tx, ORG).replan(propertyId, "2026-10-01", "2026-11-01", {}),
    );
    await channel("2026-10-20", "2026-10-22");
    expect(notices(await work()).filter((n) => n.kind === "extra_clash")).toEqual([]);
  });
});

describe("what the team does itself", () => {
  it("gives any hour that can be kept, for its own price, and can call it off", async () => {
    await settings(DEFAULT_STAY_OFFERS);
    const stay = await direct("2026-10-20", "2026-10-23");
    expect(await offer(stay, "late_check_out")).toMatchObject({ why: { kind: "off" } });
    expect(
      await refused(order({ bookingId: stay, wish: { kind: "late_check_out", time: "17:00" } })),
    ).toBe("not_offered");
    // weeks ahead, later than guests are offered, and for nothing
    const a = await order({
      bookingId: stay,
      source: "staff",
      userId: MANAGER,
      wish: { kind: "late_check_out", time: "17:00" },
      amountMinor: 0,
      tellGuest: false,
    });
    expect(a.state).toBe("confirmed");
    expect(await bill(stay)).toEqual([]);
    expect(await messages(stay)).toEqual([]);
    expect(await available("2026-10-23")).toBe(0);
    expect(notices(await work())).toEqual([]);

    // another hour for the same day replaces it
    const b = await order({
      bookingId: stay,
      source: "staff",
      userId: MANAGER,
      wish: { kind: "late_check_out", time: "13:00" },
    });
    expect((await extra(a.id)).state).toBe("cancelled");
    expect(await available("2026-10-23")).toBe(1);
    expect(await code(stay)).toMatchObject([{ to: "2026-10-23 14:00" }]);
    await run((tx) => cancelStayExtra(deps(), tx, ORG, { id: b.id, userId: MANAGER }));
    expect(await bill(stay)).toEqual([
      ["extra", "Late check-out, 13:00", 2_000],
      ["extra", "Late check-out, 13:00: cancelled", -2_000],
    ]);
    expect(await code(stay)).toMatchObject([{ to: "2026-10-23 12:00" }]);
    expect((await messages(stay)).at(-1)!.body).toContain(
      "a late check-out can no longer be done. You will not be charged for it.",
    );
  });

  it("the host's own extras: per night or per guest as they say, asked for or added at once", async () => {
    const own = async (needsConfirmation: boolean) =>
      run((tx) =>
        new DrizzleBookingEngineRepository(tx, ORG, crypto).saveExtra({
          propertyId,
          name: "Breakfast",
          description: null,
          priceMinor: 1_200,
          per: "person",
          active: true,
          needsConfirmation,
        }),
      );
    const stay = await channel("2026-10-10", "2026-10-13");
    await work();
    const at = await order({
      bookingId: stay.id,
      wish: { kind: "extra", extraId: await own(false), quantity: 3 },
    });
    expect(at.state).toBe("confirmed");
    // two guests, three breakfasts each
    expect(await bill(stay.id)).toEqual([["extra", "Breakfast × 3", 7_200]]);
    expect((await messages(stay.id))[0]!.body).toContain(
      "Breakfast is added to your stay. We will ask for the €72 on Airbnb.",
    );
    const later = await order({
      bookingId: stay.id,
      wish: { kind: "extra", extraId: await own(true), quantity: 1 },
    });
    expect(later.state).toBe("requested");
  });
});

describe("what guests are told", () => {
  const messagingDeps = () => ({
    db: handle.db,
    provider: fake,
    clock,
    crypto,
    log,
    appUrl: "https://pms.example",
  });
  const run1 = () => runAutopilot(messagingDeps(), ORG);
  const autopilot = <T>(fn: (r: DrizzleAutopilotRepository) => Promise<T>) =>
    run((tx) => fn(new DrizzleAutopilotRepository(tx, ORG, crypto)));
  const inbox = <T>(fn: (r: DrizzleMessagingRepository) => Promise<T>) =>
    run((tx) => fn(new DrizzleMessagingRepository(tx, ORG, crypto)));

  /** The guest of a channel's booking writes. */
  async function writes(remote: string, body: string, provider: string, guestLanguage = "en") {
    await run((tx) => tx.update(schema.property).set({ channexPropertyId: propertyId }));
    const sent = fake.emitGuestMessage({
      propertyId,
      bookingId: remote,
      body,
      guestName: "Clara Holm",
      guestLanguage,
      provider,
    });
    await syncThreads(messagingDeps(), { orgId: ORG, propertyId });
    const [t] = await query<{ id: string }>(
      sql`select id from message_thread where provider_thread_id = ${sent.threadId}`,
    );
    return t!.id;
  }

  beforeEach(async () => {
    fake.nowSource = () => clock.now().toString();
    await autopilot((r) =>
      r.saveSettings(null, { ...DEFAULT_AUTOPILOT, mode: "send", waitMinutes: 10 }, MANAGER),
    );
  });

  it("answers 'can we come earlier?' from the calendar, and looks again before it sends", async () => {
    clock.set("2026-10-09T08:00:00Z");
    const stay = await channel("2026-10-10", "2026-10-13", "BookingCom");
    await work();
    const threadId = await writes(stay.remote, "Hi! Is an early check-in possible?", "booking_com");
    expect(await run1()).toMatchObject({ read: 1, sent: 0, held: 0 });
    const [d] = await autopilot((r) => r.forThread(threadId));
    expect(d).toMatchObject({ state: "waiting", topics: ["early_check_in"], reasons: [] });
    expect(d!.draft).toContain(
      "An early check-in is possible on Saturday 10 October: from 14:00 (2 pm) for €9, from 13:00 (1 pm) for €18, from 12:00 (12 pm) for €27 or from 11:00 (11 am) for €36.",
    );
    const token = await run((tx) =>
      new DrizzleBookingEngineRepository(tx, ORG, crypto).stayToken(
        stay.id,
        clock.now().toString(),
      ),
    );
    expect(d!.draft).toContain(
      `You can choose it here, and it is confirmed at once: https://pms.example/guest?token=${token!}`,
    );

    // while the answer waits, somebody books the night before: noon cannot be kept any more
    await direct("2026-10-09", "2026-10-10");
    clock.advance("PT10M");
    expect(await run1()).toMatchObject({ sent: 1 });
    const [sent] = await messages(stay.id);
    expect(sent!.body).toContain("from 13:00 (1 pm) for €18");
    expect(sent!.body).not.toContain("12:00");
  });

  it("says who is in the way, in the guest's language", async () => {
    clock.set("2026-10-09T08:00:00Z");
    await settings({ ...ON, cleanMinutes: 240 });
    await direct("2026-10-09", "2026-10-10");
    const stay = await channel("2026-10-10", "2026-10-13", "BookingCom");
    await work();
    const threadId = await writes(
      stay.remote,
      "Bonjour, une arrivée anticipée est-elle possible ?",
      "booking_com",
      "fr",
    );
    await run1();
    const [d] = await autopilot((r) => r.forThread(threadId));
    expect(d!.draft).toContain(
      "D'autres voyageurs partent à 11:00 le samedi 10 octobre et nous faisons le ménage après leur départ : une arrivée anticipée n'est donc pas possible. Vous pouvez entrer à partir de 15:00.",
    );
  });

  it("only drafts a price on Airbnb, without a link, and leaves it to a person when nothing is offered", async () => {
    clock.set("2026-10-09T08:00:00Z");
    const stay = await channel("2026-10-10", "2026-10-13");
    await work();
    const threadId = await writes(stay.remote, "Can we check in earlier?", "airbnb");
    expect(await run1()).toMatchObject({ read: 1, sent: 0 });
    const [d] = await autopilot((r) => r.forThread(threadId));
    expect(d).toMatchObject({
      state: "ready",
      reasons: [{ kind: "paid_there", topic: "early_check_in", channel: "Airbnb" }],
    });
    expect(d!.draft).toContain("Tell us what suits you, and we will arrange it here.");
    expect(d!.draft).not.toContain("http");

    await settings(DEFAULT_STAY_OFFERS);
    clock.advance("PT1M");
    await writes(stay.remote, "Is a late check-out possible?", "airbnb");
    await run1();
    expect((await autopilot((r) => r.forThread(threadId))).at(-1)).toMatchObject({
      state: "held",
      reasons: [
        { kind: "person", topic: "early_check_in" },
        { kind: "person", topic: "late_check_out" },
      ],
    });
  });

  it("offers them in a message of the host's own, and says nothing when there is nothing", async () => {
    clock.set("2026-10-09T08:00:00Z");
    const templateId = await inbox((r) =>
      r.saveTemplate({
        name: `Extras ${String(nth)}`,
        category: "arrival",
        locale: "en",
        channelScope: null,
        body: "Hi {{guest.first_name}}, one day to go. {{stay.offers}}",
        warnings: [],
        createdBy: MANAGER,
      }),
    );
    const ruleId = await inbox((r) =>
      r.saveRule({
        name: "Offer extras",
        trigger: "before_arrival",
        offsetDays: -1,
        atLocalTime: "09:00",
        conditions: { propertyIds: [propertyId] },
        templateId,
        quietFrom: null,
        quietTo: null,
        createdBy: MANAGER,
      }),
    );
    await inbox((r) => r.setRuleEnabled(ruleId, true));
    const stay = await direct("2026-10-10", "2026-10-13");
    expect(await runAutomation(messagingDeps(), ORG)).toMatchObject({ sent: 1, failed: 0 });
    const [first] = await messages(stay);
    expect(first!.body).toMatch(
      /^Hi Marta, one day to go\. An early check-in is possible on Saturday 10 October: .*\nYou can arrive on an earlier day: from Friday 9 October for €85\.\nYou can stay longer: until Wednesday 14 October for €85, .*\nYou can choose it here, and it is confirmed at once: https:\/\/pms\.example\/guest\?token=\w+$/u,
    );

    await settings(DEFAULT_STAY_OFFERS);
    const other = await direct("2026-10-10", "2026-10-11");
    expect(await runAutomation(messagingDeps(), ORG)).toMatchObject({ sent: 0, skipped: 1 });
    expect(await messages(other)).toEqual([]);
    const [skipped] = await query<{ reason: string }>(
      sql`select reason from automation_run where rule_id = ${ruleId} and state = 'skipped'`,
    );
    expect(skipped!.reason).toBe("nothing to offer for this stay");
  });

  it("shows the host what a guest would be told, on a stay that is made up", async () => {
    clock.set("2026-10-09T08:00:00Z");
    const sample = (moment: "before" | "during") =>
      run((tx) =>
        sampleStay({ ...deps(), appUrl: "https://pms.example" }, tx, ORG, {
          propertyId,
          timezone: "Europe/Lisbon",
          moment,
        }),
      );
    const before = await sample("before");
    // near enough for an early check-in to be on offer, as the settings have it
    expect(before).toMatchObject({ arrivalDate: "2026-10-12", departureDate: "2026-10-16" });
    expect(before.offers!.list.find((o) => o.kind === "early_check_in")).toMatchObject({
      state: "open",
      day: "2026-10-12",
    });
    const during = await sample("during");
    expect(during.arrivalDate).toBe("2026-10-08");
    expect(during.offers!.list.find((o) => o.kind === "late_check_out")).toMatchObject({
      state: "open",
      ask: true,
    });
    // nothing was written: there is no such stay
    expect(await query(sql`select id from booking where property_id = ${propertyId}`)).toEqual([]);
  });

  it("the guest's page has the agreed hour, the offers that are left and the order", async () => {
    clock.set("2026-10-09T08:00:00Z");
    const stay = await direct("2026-10-10", "2026-10-13");
    const page = () => run((tx) => guestPortal(deps(), tx, ORG, stay));
    expect((await page())!.property.checkInTime).toBe("15:00");
    await order({ bookingId: stay, wish: { kind: "early_check_in", time: "13:00" } });
    const p = (await page())!;
    expect(p.property.checkInTime).toBe("13:00");
    expect(p.orders).toMatchObject([
      { kind: "early_check_in", time: "13:00", state: "confirmed", amountMinor: 2_000 },
    ]);
    expect(p.offers).toMatchObject([
      { kind: "early_check_in", state: "closed", why: { kind: "agreed", at: "13:00" } },
      { kind: "late_check_out", state: "closed", why: { kind: "too_early" } },
      { kind: "extra_night", state: "open" },
    ]);
    expect(p.paidOn).toBeNull();
  });
});
