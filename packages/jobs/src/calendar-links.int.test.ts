import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  calendarAddress,
  createProperty,
  FakeCalendarReader,
  FakeClock,
  FakePaymentProvider,
  Id,
  ingestProperty,
  LocalDate,
  NO_BOOKING_RULES,
  type BookingRules,
  type Crypto,
  type DomainEvent,
} from "@pms/core";
import { FakeProvider } from "@pms/connectivity";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  BookingRepositoryPerCall,
  drainOutbox,
  DrizzleAnalyticsRepository,
  DrizzleCalendarLinkRepository,
  DrizzleNoticeRepository,
  DrizzleOwnerRepository,
  DrizzlePropertyRepository,
  DrizzleReservationRepository,
  loadDoubleBookings,
  loadStays,
  loadYearNights,
  rawRows,
  schema,
  sql,
  withoutTenant,
  withTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import { rollup } from "./analytics.js";
import { closedForSite, saveBookingRules } from "./availability.js";
import { cancelStay, createHold, type EngineDeps } from "./booking-engine.js";
import {
  changeCalendarLink,
  closeCalendarLink,
  fetchCalendar,
  forgetOldCalendarEntries,
  moveCalendarLink,
  openCalendarLink,
  readCalendarLink,
  readDueCalendars,
  settleGuest,
  settleReading,
  type LinkReading,
} from "./calendar-links.js";
import { combineListings } from "./combine.js";
import { onlyLooking } from "./only-looking.js";
import { replanOperations } from "./operations.js";
import { bookStaffStay, priceStaffStay } from "./staff-booking.js";
import type { JobControl } from "./worker/ari-push.js";
import { deriveAvailability } from "./worker/availability-derive.js";
import { runSystemJob, type WorkerDeps, type WorkerWiring } from "./worker/runtime.js";

/**
 * Calendars of sites that have no connection (spec 06 §6.7a), from what a site writes to what the
 * channels are told: a guest over there takes the nights here, never twice and never for ever.
 */
let handle: DbHandle;
const ORG = Id.next();
const ANA = Id.next();
const log = createLogger({ level: "silent", service: "test" });
const clock = new FakeClock("2026-10-01T09:00:00Z");
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `${randomBytes(4).toString("hex")}:${p}`,
  open: async (p) => p.slice(p.indexOf(":") + 1),
};
const fake = new FakeProvider({ seed: 5, rules: [] });
fake.nowSource = () => clock.now().toString();
const calendars = new FakeCalendarReader();
let engine: EngineDeps;

const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
const ana = <T>(fn: (tx: Tx) => Promise<T>) =>
  withTenant(handle.db, { orgId: ORG, actor: { type: "user", id: ANA } }, fn);
const query = <T>(q: ReturnType<typeof sql>) => run((tx) => rawRows<T>(tx, q));
const deps = () => ({ db: handle.db, clock, crypto, log, calendars });
const nowMs = () => clock.now().epochMilliseconds;

interface Listing {
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
}
let home: Listing;
let nth = 0;

async function newListing(rooms = 1): Promise<Listing> {
  nth++;
  const made = await withTenant(
    handle.db,
    { orgId: ORG, actor: { type: "system", id: "t" } },
    (tx) =>
      createProperty(
        {
          repo: new DrizzlePropertyRepository(tx, ORG),
          clock,
          orgId: ORG,
          horizonDays: 90,
          webhookCredentials: async () => ({ token: `tok-${String(nth)}`, secretSealed: "s:x" }),
        },
        {
          title: `Chiado Loft ${String(nth)}`,
          kind: rooms > 1 ? "multi_unit" : "single_unit",
          currency: "EUR",
          timezone: "Europe/Lisbon",
          ...(rooms > 1
            ? {
                roomTypes: [{ title: "Flat", countOfRooms: rooms, occAdults: 2, occChildren: 0 }],
              }
            : {}),
        },
      ),
  );
  if (!made.ok) throw made.error;
  const l = {
    propertyId: made.value.property.id,
    roomTypeId: made.value.roomTypes[0]!.id,
    ratePlanId: made.value.ratePlans[0]!.id,
  };
  await run(async (tx) => {
    await tx.execute(
      sql`update property set state = 'live', created_at = ${clock.now().toString()} where id = ${l.propertyId}`,
    );
    await tx.execute(
      sql`update rate_day set values = jsonb_set(values, '{rate}', '10000') where rate_plan_id = ${l.ratePlanId}`,
    );
  });
  return l;
}

type Event = [from: string, to: string, summary?: string];
const ics = (...events: Event[]) =>
  [
    "BEGIN:VCALENDAR",
    ...events.flatMap(([from, to, summary = "Reserved"], i) => [
      "BEGIN:VEVENT",
      // a new id at every reading, as some sites do
      `UID:${String(i)}-${String(Math.random())}@site`,
      `DTSTART;VALUE=DATE:${from.replaceAll("-", "")}`,
      `DTEND;VALUE=DATE:${to.replaceAll("-", "")}`,
      `SUMMARY:${summary}`,
      "END:VEVENT",
    ]),
    "END:VCALENDAR",
  ].join("\r\n");
/** The words of a site that has one for everything. */
const SHUT = "CLOSED - Not available";

const VRBO = "www.vrbo.com";
const BOOKING = "ical.booking.com";
const address = (host = VRBO, at = home) =>
  `https://${host}/icalendar/${at.roomTypeId.slice(-12)}.ics`;
const show = (events: Event[], host = VRBO, at = home) =>
  calendars.set(address(host, at), ics(...events));

/** What the page behind an address holds, as the form reads it before anything is saved. */
async function look(url: string) {
  const a = calendarAddress(url);
  if (!a.ok) throw new Error(a.problem);
  const fetched = await fetchCalendar(deps(), { ...a, timezone: "Europe/Lisbon" });
  if (!fetched.ok || "unchanged" in fetched) throw new Error("not read");
  return { ...a, reading: fetched.reading };
}
/** Links the listing with a site's calendar, as the form does. */
async function link(
  events: Event[],
  o: { host?: string; takeClosed?: boolean; at?: Listing } = {},
): Promise<string> {
  const at = o.at ?? home;
  show(events, o.host, at);
  const seen = await look(address(o.host, at));
  return ana((tx) =>
    openCalendarLink(deps(), tx, ORG, {
      ...seen,
      propertyId: at.propertyId,
      roomTypeId: at.roomTypeId,
      name: "",
      takeClosed: o.takeClosed ?? true,
    }),
  );
}
/** Ten minutes later: its turn has come. */
async function read(id: string): Promise<LinkReading> {
  await run((tx) =>
    tx.execute(
      sql`update calendar_link set next_read_at = ${clock.now().toString()} where id = ${id}`,
    ),
  );
  return readCalendarLink(deps(), ORG, id);
}
const entries = (id: string) =>
  run((tx) => new DrizzleCalendarLinkRepository(tx, ORG, crypto).entries(id));

/** Nights with nothing left, as the channels are told. */
const closed = async (l = home): Promise<string[]> =>
  (
    await query<{ date: string }>(
      sql`select to_char(date, 'MM-DD') as date from availability_day where room_type_id = ${l.roomTypeId} and open_channels = 0 order by availability_day.date`,
    )
  ).map((r) => r.date);
const double = async (l = home) =>
  (await run((tx) => loadDoubleBookings(tx, clock.now().toString()))).filter((d) =>
    d.stays.some((s) => s.roomTypeId === l.roomTypeId),
  );
const alerts = async (type: string, at = home) =>
  (await run((tx) => new DrizzleAnalyticsRepository(tx, ORG).alerts("open"))).filter(
    (a) => a.type === type && a.propertyId === at.propertyId,
  );
/** What the notices are made from. */
const told = () =>
  run((tx) =>
    new DrizzleNoticeRepository(tx, ORG, crypto).written(
      "2026-01-01T00:00:00Z",
      clock.now().toString(),
    ),
  );
const cleans = (at = home) =>
  query<{ date: string; state: string }>(
    sql`select to_char(date, 'MM-DD') as date, state from turnover_task where property_id = ${at.propertyId} order by turnover_task.date`,
  );

/** The worker does what it does with every booking. */
async function settle(): Promise<DomainEvent[]> {
  const events: DomainEvent[] = [];
  await withoutTenant(handle.db, (tx) =>
    drainOutbox(tx, { publish: async (e) => void events.push(e) }, 500),
  );
  for (const e of events)
    if (e.type === "booking.revision_applied") {
      await deriveAvailability(handle.db, e, log, nowMs());
      await replanOperations(deps(), e);
    }
  return events;
}
async function ingest(at: Listing): Promise<void> {
  clock.advance({ seconds: 1 });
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
const nights = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let d = LocalDate.parse(from); d.toString() < to; d = d.plusDays(1)) out.push(d.toString());
  return out;
};
/** A booking of a channel, as the feed brings it. */
async function channel(from: string, to: string, at = home, otaName = "AirBNB") {
  const rev = fake.emitBooking({
    ...at,
    arrivalDate: from,
    departureDate: to,
    days: Object.fromEntries(nights(from, to).map((d) => [d, 9_000])),
    otaName,
  });
  await ingest(at);
  await settle();
  const [b] = await query<{ id: string }>(
    sql`select id from booking where channex_booking_id = ${rev.bookingId}`,
  );
  const cancel = async () => {
    fake.cancelBooking(rev.bookingId);
    await ingest(at);
    await settle();
  };
  return { id: b!.id, cancel };
}
const stay = (from: string, to: string, at = home) => ({
  ...at,
  arrivalDate: from,
  departureDate: to,
  adults: 2,
  children: 0,
});
const typed = (from: string, to: string, at = home) => ({
  ...stay(from, to, at),
  pets: 0,
  waived: [],
  totalMinor: null,
});
const tryByHand = (from: string, to: string, at = home) =>
  ana((tx) =>
    bookStaffStay(engine, tx, ORG, {
      ...typed(from, to, at),
      guest: { name: "Marta", surname: "Reis" },
      payment: "later",
      allowBroken: true,
      askGuest: false,
      confirm: false,
      source: "phone",
      createdBy: ANA,
    }),
  );
/** A guest who called, typed in at the desk. */
async function byHand(from: string, to: string, at = home): Promise<string> {
  const r = await tryByHand(from, to, at);
  if (!r.ok) throw new Error(r.error);
  await settle();
  return r.bookingId;
}
async function cancel(bookingId: string): Promise<void> {
  const free = { feeMinor: 0, goneMinor: 0, today: "2026-10-01", reason: "ill" };
  clock.advance({ seconds: 1 });
  await ana((tx) => cancelStay(engine, tx, ORG, bookingId, free));
  await settle();
}
const rules = (r: Partial<BookingRules>, at = home) =>
  run((tx) =>
    saveBookingRules(
      tx,
      ORG,
      [{ propertyId: at.propertyId, rules: { ...NO_BOOKING_RULES, ...r } }],
      nowMs(),
      ANA,
    ),
  );

beforeAll(async () => {
  handle = await createTestDb();
  engine = {
    db: handle.db,
    clock,
    crypto,
    log,
    mailer: { send: async () => undefined },
    payments: new FakePaymentProvider(),
    appUrl: "https://pms.example",
  };
  await withoutTenant(handle.db, async (tx) => {
    await tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-cal", country: "PT", defaultCurrency: "EUR" });
    await tx.insert(schema.user).values({
      id: ANA,
      email: "ana@example.com",
      name: "Ana",
      passwordHash: "x",
      locale: "en",
    });
  });
}, 60_000);
afterAll(() => handle.close());
beforeEach(async () => {
  clock.set("2026-10-01T09:00:00Z");
  home = await newListing();
});

describe("a linked calendar", () => {
  it("closes the nights of a guest on the other site, and opens them when they cancel", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    expect(await closed()).toEqual(["10-10", "10-11", "10-12"]);
    // the dates moved: never a moment in which the nights in common are open
    show([["2026-10-11", "2026-10-15"]]);
    expect(await read(id)).toMatchObject({ state: "applied", added: 1, removed: 1 });
    expect(await closed()).toEqual(["10-11", "10-12", "10-13", "10-14"]);
    show([["2026-10-20", "2026-10-21"]]);
    await read(id);
    expect(await closed()).toEqual(["10-20"]);
    // and the channels hear of every change
    expect((await settle()).some((e) => e.type === "ari.changed")).toBe(true);
  });

  it("changes nothing when the site has nothing new", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    const versions = () =>
      query(
        sql`select date::text, version from availability_day where room_type_id = ${home.roomTypeId} order by date`,
      );
    const before = await versions();
    expect(await read(id)).toMatchObject({ added: 0, removed: 0, changed: false });
    // the same calendar written anew, with new ids
    show([["2026-10-10", "2026-10-13"]]);
    expect(await read(id)).toMatchObject({ added: 0, removed: 0, changed: false });
    expect(await versions()).toEqual(before);
  });

  it("keeps the nights it knows when the site has trouble, and says so in time", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    calendars.set(address(), { problem: "busy" });
    expect(await read(id)).toEqual({ state: "problem", problem: "busy" });
    clock.advance("PT2H");
    await read(id);
    expect(await alerts("calendar_unreadable")).toEqual([]);
    clock.advance("PT2H");
    await read(id);
    await read(id);
    expect(await closed()).toEqual(["10-10", "10-11", "10-12"]);
    expect(await alerts("calendar_unreadable")).toMatchObject([
      { key: id, params: { site: "Vrbo" }, link: `/channels/calendars/${id}` },
    ]);
    expect((await told()).unreadable).toMatchObject([{ linkId: id, propertyId: home.propertyId }]);
    // asked less often now, and at its usual pace once it answers
    const next = async () =>
      (
        await query<{ m: number }>(
          sql`select (extract(epoch from next_read_at - ${clock.now().toString()}::timestamptz) / 60)::int as m from calendar_link where id = ${id}`,
        )
      )[0]!.m;
    expect(await next()).toBe(30);
    show([["2026-10-10", "2026-10-13"]]);
    await read(id);
    expect(await next()).toBe(10);
    expect(await alerts("calendar_unreadable")).toEqual([]);
  });

  it("does not open everything because a calendar is suddenly empty", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    show([]);
    expect(await read(id)).toMatchObject({ state: "waiting" });
    clock.advance("PT30M");
    expect(await read(id)).toMatchObject({ state: "waiting" });
    expect(await closed()).toHaveLength(3);
    // it was a hiccup
    show([["2026-10-10", "2026-10-13"]]);
    expect(await read(id)).toMatchObject({ state: "applied", changed: false });
    // this time it stays empty
    show([]);
    await read(id);
    clock.advance("PT61M");
    expect(await read(id)).toMatchObject({ state: "applied", removed: 1 });
    expect(await closed()).toEqual([]);
  });

  it("opens the nights at once when the host says that nobody is left", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    show([]);
    await read(id);
    clock.advance("PT1M");
    const startedAt = clock.now().toString();
    const url = { url: address(), site: "vrbo" as const, timezone: "Europe/Lisbon" };
    const fetched = await fetchCalendar(deps(), { ...url, etag: '"v2"' }, { believeEmpty: true });
    expect(
      await ana((tx) =>
        settleReading(deps(), tx, ORG, id, fetched, { startedAt, believeEmpty: true }),
      ),
    ).toMatchObject({ removed: 1 });
    expect(await closed()).toEqual([]);
  });

  it("takes the answer that was asked for last, whichever comes in first", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    const before = { startedAt: clock.now().toString(), ...(await look(address())) };
    clock.advance("PT1M");
    show([["2026-10-20", "2026-10-21"]]);
    await read(id);
    // a slow site: what it said a minute ago arrives only now
    const late = await run((tx) =>
      settleReading(deps(), tx, ORG, id, { ok: true, name: null, reading: before.reading }, before),
    );
    expect(late).toMatchObject({ state: "skipped" });
    expect(await closed()).toEqual(["10-20"]);
  });

  it("closes nights the site only keeps closed when the host wants that", async () => {
    const events: Event[] = [
      ["2026-10-10", "2026-10-12"],
      ["2026-10-20", "2026-10-23", "Blocked"],
    ];
    const id = await link(events, { takeClosed: false });
    expect(await closed()).toEqual(["10-10", "10-11"]);
    await ana((tx) => changeCalendarLink(deps(), tx, ORG, id, { takeClosed: true }));
    expect(await closed()).toEqual(["10-10", "10-11", "10-20", "10-21", "10-22"]);
    await ana((tx) => changeCalendarLink(deps(), tx, ORG, id, { takeClosed: false }));
    expect(await closed()).toEqual(["10-10", "10-11"]);
  });

  it("is not read while it is paused, and its nights stay closed", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    calendars.set(address(), { problem: "not_found" });
    await read(id);
    clock.advance("PT2H");
    await read(id);
    expect(await alerts("calendar_unreadable")).toHaveLength(1);
    await ana((tx) => changeCalendarLink(deps(), tx, ORG, id, { paused: true }));
    // somebody knows about it now
    expect(await alerts("calendar_unreadable")).toEqual([]);
    show([]);
    expect(await read(id)).toMatchObject({ state: "skipped" });
    expect(await closed()).toEqual(["10-10", "10-11", "10-12"]);
    show([["2026-10-20", "2026-10-21"]]);
    await ana((tx) => changeCalendarLink(deps(), tx, ORG, id, { paused: false }));
    expect(await readCalendarLink(deps(), ORG, id)).toMatchObject({ state: "applied" });
    expect(await closed()).toEqual(["10-20"]);
  });

  it("frees its nights when the link is removed, and only its own", async () => {
    await byHand("2026-10-12", "2026-10-14");
    const id = await link([
      ["2026-10-05", "2026-10-07"],
      ["2026-10-10", "2026-10-13", "Blocked"],
    ]);
    expect(await closed()).toEqual(["10-05", "10-06", "10-10", "10-11", "10-12", "10-13"]);
    // closed is closed, whoever sleeps there: that is no double booking
    expect(await double()).toEqual([]);
    await ana((tx) => closeCalendarLink(deps(), tx, ORG, id));
    expect(await closed()).toEqual(["10-12", "10-13"]);
    expect(await read(id)).toMatchObject({ state: "skipped" });
    // the same calendar can be linked again, once
    await link([["2026-10-05", "2026-10-07"]]);
    await expect(link([["2026-10-05", "2026-10-07"]])).rejects.toMatchObject({
      code: "calendar_linked",
    });
  });

  it("plans the cleaning after a guest it only knows from the calendar", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    expect(await cleans()).toEqual([{ date: "10-13", state: "planned" }]);
    show([["2026-10-10", "2026-10-14"]]);
    await read(id);
    expect(await cleans()).toEqual([
      { date: "10-13", state: "cancelled" },
      { date: "10-14", state: "planned" },
    ]);
  });

  it("is read when its turn has come, and not before", async () => {
    await link([["2026-10-10", "2026-10-13"]]);
    const mine = () => calendars.asked.filter((u) => u === address()).length;
    const before = mine();
    await readDueCalendars(deps());
    expect(mine()).toBe(before);
    clock.advance("PT11M");
    show([["2026-10-10", "2026-10-12"]]);
    const r = await readDueCalendars(deps());
    expect(r.changed).toContainEqual({ orgId: ORG, propertyId: home.propertyId });
    expect(mine()).toBe(before + 1);
    await readDueCalendars(deps());
    expect(mine()).toBe(before + 1);
  });

  it("asks for new prices around a guest of another site, like around one of ours", async () => {
    const asked: Array<[name: string, data: unknown]> = [];
    const sweep = () =>
      runSystemJob(
        { log, db: handle.db } as unknown as WorkerWiring,
        { calendars: deps() } as unknown as WorkerDeps,
        "calendar.sweep",
        {},
        { id: "job-1" } as unknown as JobControl,
        async (_queue, name, data) => void asked.push([name, data]),
      );
    await link([]);
    await run((tx) =>
      tx.insert(schema.smartPricing).values({
        ratePlanId: home.ratePlanId,
        orgId: ORG,
        propertyId: home.propertyId,
        mode: "suggest",
        baseMinor: 10_000,
        minMinor: 8_000,
        maxMinor: 20_000,
      }),
    );
    clock.advance("PT11M");
    show([["2026-10-10", "2026-10-13"]]);
    await sweep();
    expect(asked).toEqual([
      ["smart_pricing.property", { orgId: ORG, propertyId: home.propertyId }],
    ]);
    // nothing new the next time
    clock.advance("PT11M");
    await sweep();
    expect(asked).toHaveLength(1);
  });

  it("keeps the nights a guest has slept there when the site drops the stay", async () => {
    const id = await link([["2026-09-29", "2026-10-05"]]);
    expect(await closed()).toEqual(["10-01", "10-02", "10-03", "10-04"]);
    clock.set("2026-10-03T09:00:00Z");
    show([]);
    await read(id);
    clock.advance("PT61M");
    await read(id);
    expect(await closed()).toEqual(["10-01", "10-02"]);
    expect(
      await query(
        sql`select date_from::text as "from", date_to::text as "to" from unit_block where calendar_link_id = ${id} and cancelled_at is null`,
      ),
    ).toEqual([{ from: "2026-09-29", to: "2026-10-03" }]);
  });

  it("forgets a guest's words when the stay is long over, and nobody's nights", async () => {
    const id = await link([["2026-10-10", "2026-10-13", "Reserved - Ana P"]]);
    clock.set("2027-02-01T09:00:00Z");
    expect((await entries(id))[0]!.summary).toBe("Reserved - Ana P");
    expect(await forgetOldCalendarEntries(deps())).toBeGreaterThan(0);
    expect(await entries(id)).toMatchObject([{ summary: "", outcome: "adds" }]);
  });
});

describe("the look before it is saved", () => {
  it("shows what linking does, because it is the same thing, and leaves nothing behind", async () => {
    const b = await byHand("2026-10-20", "2026-10-23");
    await channel("2026-11-02", "2026-11-05");
    show([
      ["2026-10-10", "2026-10-12"],
      ["2026-10-20", "2026-10-23"],
      ["2026-11-04", "2026-11-07"],
      ["2026-12-01", "2026-12-03", "Not available"],
    ]);
    const seen = await look(address());
    const { propertyId, roomTypeId } = home;
    const linked = async (tx: Tx) => {
      const id = await openCalendarLink(deps(), tx, ORG, {
        ...seen,
        propertyId,
        roomTypeId,
        name: "",
        takeClosed: true,
      });
      const known = await new DrizzleCalendarLinkRepository(tx, ORG, crypto).entries(id);
      const doubles = await loadDoubleBookings(tx, clock.now().toString());
      return {
        entries: known.map(({ from, kind, outcome, stayId }) => ({ from, kind, outcome, stayId })),
        full: await rawRows(
          tx,
          sql`select date::text, open_channels from availability_day where room_type_id = ${roomTypeId} order by 1`,
        ),
        doubles: doubles
          .filter((d) => d.stays.some((s) => s.roomTypeId === roomTypeId))
          .map((d) => d.nights),
      };
    };
    const everything = () =>
      query(sql`select (select count(*)::int from calendar_link) as links,
        (select count(*)::int from calendar_link_entry) as entries,
        (select count(*)::int from unit_block) as blocks,
        (select count(*)::int from alert) as alerts,
        (select count(*)::int from outbox_event) as events,
        (select sum(version)::int from availability_day) as told`);

    const before = await everything();
    const beforehand = await ana((tx) => onlyLooking(tx, linked));
    expect(await everything()).toEqual(before);
    expect(beforehand.entries).toMatchObject([
      { kind: "stay", outcome: "adds" },
      { kind: "stay", outcome: "same", stayId: b },
      { kind: "stay", outcome: "clash" },
      { kind: "closed", outcome: "adds" },
    ]);
    expect(beforehand.doubles).toEqual([["2026-11-04"]]);

    expect(await ana(linked)).toEqual(beforehand);
    expect(await everything()).not.toEqual(before);
  });
});

describe("our calendar for the site", () => {
  const seenBy = async (linkId: string | null, from = "2026-10-01", to = "2026-10-31") =>
    [...(await run((tx) => closedForSite(tx, ORG, { ...home, linkId, from, to, nowMs: nowMs() })))]
      .sort()
      .map((d) => d.slice(5));

  it("has every night that is taken here, and none of its own", async () => {
    await byHand("2026-10-12", "2026-10-14");
    const id = await link([["2026-10-05", "2026-10-07"]]);
    const other = await link([["2026-10-20", "2026-10-21"]], { host: BOOKING });
    expect(await seenBy(id)).toEqual(["10-12", "10-13", "10-20"]);
    expect(await seenBy(other)).toEqual(["10-05", "10-06", "10-12", "10-13"]);
  });

  it("leaves out the nights kept free around its own guests, or they would grow every time", async () => {
    await rules({ gapNights: 1 });
    await byHand("2026-10-12", "2026-10-14");
    const id = await link([["2026-10-05", "2026-10-07"]], { host: BOOKING });
    expect(await closed()).toEqual([
      ...["10-04", "10-05", "10-06", "10-07"],
      ...["10-11", "10-12", "10-13", "10-14"],
    ]);
    expect(await seenBy(id)).toEqual(["10-11", "10-12", "10-13", "10-14"]);
  });

  it("has the nights of a stopped price list, and not those of a guest who is still typing", async () => {
    const id = await link([]);
    await run((tx) =>
      tx.execute(
        sql`update rate_day set values = values || '{"stopSell": true}'::jsonb where rate_plan_id = ${home.ratePlanId} and date = '2026-10-15'`,
      ),
    );
    await ana((tx) =>
      createHold(engine, tx, ORG, {
        ...stay("2026-10-20", "2026-10-22"),
        childAges: [],
        extras: [],
        promoCode: null,
        locale: "en",
      }),
    );
    expect(await closed()).toEqual(["10-20", "10-21"]);
    expect(await seenBy(id)).toEqual(["10-15"]);
  });
});

describe("two guests for one bed", () => {
  it("are told about at once, whichever way the second one came", async () => {
    const b = await byHand("2026-10-10", "2026-10-13");
    const id = await link([["2026-10-12", "2026-10-15"]]);
    const [d, ...more] = await double();
    expect(more).toEqual([]);
    expect(d).toMatchObject({ kind: "stays", nights: ["2026-10-12"], by: 1 });
    expect(d!.stays).toMatchObject([
      { bookingId: b, link: null },
      { bookingId: null, link: { id, name: "Vrbo" }, arrivalDate: "2026-10-12" },
    ]);
    // the guest on the other site cannot be moved from here
    expect(d!.solvedBy).toHaveLength(1);
    expect(await alerts("double_booking")).toMatchObject([
      {
        severity: "critical",
        link: `/reservations/${b}/move`,
        params: { stays: 2, bookings: b, site: "Vrbo", calendar: id },
      },
    ]);
  });

  it("are not told about twice, and the alarm ends when one of them cancels", async () => {
    const id = await link([["2026-10-12", "2026-10-15"]]);
    // the channel sold the nights before it heard that they were gone
    const { id: b } = await channel("2026-10-14", "2026-10-16");
    const [first] = await alerts("double_booking");
    expect(first).toBeDefined();
    expect((await entries(id))[0]).toMatchObject({ outcome: "clash", stayId: b });
    show([["2026-10-12", "2026-10-15", "Reserved - Ana"]]);
    await read(id);
    expect((await alerts("double_booking")).map((a) => a.id)).toEqual([first!.id]);
    show([["2026-10-12", "2026-10-14"]]);
    await read(id);
    expect(await alerts("double_booking")).toEqual([]);
    expect(await double()).toEqual([]);
  });

  it("are one guest when somebody says so, until it is taken back", async () => {
    const b = await byHand("2026-10-10", "2026-10-13");
    const id = await link([["2026-10-11", "2026-10-13"]]);
    expect(await double()).toHaveLength(1);
    const [e] = await entries(id);
    await ana((tx) => settleGuest(deps(), tx, ORG, e!.id, { same: true, bookingId: b }));
    expect(await double()).toEqual([]);
    expect(await alerts("double_booking")).toEqual([]);
    expect((await entries(id))[0]).toMatchObject({
      outcome: "same",
      settled: true,
      said: true,
      blockId: null,
    });
    await read(id);
    expect((await entries(id))[0]).toMatchObject({ outcome: "same", settled: true, said: true });
    await ana((tx) => settleGuest(deps(), tx, ORG, e!.id, { same: false }));
    expect(await double()).toHaveLength(1);
  });

  it("can both be elsewhere: then nobody here can be moved", async () => {
    const vrbo = await link([["2026-10-10", "2026-10-13"]]);
    const google = await link([["2026-10-11", "2026-10-13", "Family Costa"]], {
      host: "calendar.google.com",
    });
    expect((await double())[0]).toMatchObject({
      nights: ["2026-10-11", "2026-10-12"],
      solvedBy: [],
      stays: [{ link: { id: vrbo } }, { link: { id: google } }],
    });
    const [alert] = await alerts("double_booking");
    expect(alert).toMatchObject({
      link: `/channels/calendars/${vrbo}`,
      params: { stays: 2, bookings: "" },
    });
    expect((await told()).doubles).toContainEqual(
      expect.objectContaining({ alertId: alert!.id, bookingId: null, linkId: vrbo }),
    );
    // the host writes every guest into the family calendar as well
    const [e] = await entries(google);
    await ana((tx) => settleGuest(deps(), tx, ORG, e!.id, { same: true, bookingId: null }));
    expect(await double()).toEqual([]);
    expect(await closed()).toEqual(["10-10", "10-11", "10-12"]);
    // one of the two calendars loses the guest: the nights stay closed for the other
    show([["2026-11-01", "2026-11-02"]]);
    await read(vrbo);
    expect((await closed()).slice(0, 2)).toEqual(["10-11", "10-12"]);
  });

  it("does not call our own nights coming back a second guest", async () => {
    const b = await channel("2026-10-10", "2026-10-13");
    // Booking.com read our calendar and closed the same nights
    const id = await link([["2026-10-10", "2026-10-13", SHUT]], { host: BOOKING });
    expect(await double()).toEqual([]);
    expect(await entries(id)).toMatchObject([{ outcome: "same", blockId: null }]);
    // the guest cancels: the nights are open at once, though the site still has them closed
    await b.cancel();
    expect(await closed()).toEqual([]);
    expect((await entries(id))[0]).toMatchObject({ outcome: "same" });
    // two days later it is clear that the site has its own reasons
    clock.advance("PT49H");
    await read(id);
    expect(await closed()).toEqual(["10-10", "10-11", "10-12"]);
  });

  it("knows its own nights with those kept free around them", async () => {
    await rules({ gapNights: 1 });
    const b = await channel("2026-10-10", "2026-10-13");
    const id = await link([["2026-10-09", "2026-10-14", SHUT]], { host: BOOKING });
    expect(await entries(id)).toMatchObject([{ outcome: "same", blockId: null }]);
    expect(await double()).toEqual([]);
    await b.cancel();
    expect(await closed()).toEqual([]);
  });
});

describe("a guest of the site who is typed in here", () => {
  it("is the same guest, and leaves the nights closed when the booking goes", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    // somebody else for some of these nights: they are taken
    expect(await tryByHand("2026-10-11", "2026-10-13")).toMatchObject({ ok: false });
    expect(
      await run((tx) => priceStaffStay(engine, tx, ORG, typed("2026-10-10", "2026-10-13"))),
    ).toMatchObject({
      blocked: [],
      typesIn: { linkId: id, site: "Vrbo" },
    });
    const b = await byHand("2026-10-10", "2026-10-13");
    expect(await entries(id)).toMatchObject([{ outcome: "same", stayId: b, blockId: null }]);
    expect(await double()).toEqual([]);
    expect(await cleans()).toEqual([{ date: "10-13", state: "planned" }]);
    await cancel(b);
    expect(await entries(id)).toMatchObject([{ outcome: "adds", stayId: null }]);
    expect(await closed()).toEqual(["10-10", "10-11", "10-12"]);
    expect((await cleans()).filter((c) => c.state === "planned")).toHaveLength(1);
  });

  it("has booked already, whatever the host asks of guests who still can", async () => {
    await run((tx) =>
      tx.execute(
        sql`update rate_day set values = jsonb_set(values, '{minStayArrival}', '5') where rate_plan_id = ${home.ratePlanId}`,
      ),
    );
    const priced = () =>
      run((tx) => priceStaffStay(engine, tx, ORG, typed("2026-10-10", "2026-10-13")));
    expect((await priced()).broken).toHaveLength(1);
    await link([["2026-10-10", "2026-10-13"]]);
    expect(await priced()).toMatchObject({ blocked: [], broken: [], typesIn: { site: "Vrbo" } });
  });

  it("is that also on a site that does not say who is a guest", async () => {
    const id = await link([["2026-10-10", "2026-10-13", SHUT]], { host: BOOKING });
    expect(await cleans()).toEqual([]);
    const b = await byHand("2026-10-10", "2026-10-13");
    expect(await entries(id)).toMatchObject([{ outcome: "same", settled: true, said: false }]);
    expect(await cleans()).toEqual([{ date: "10-13", state: "planned" }]);
    await cancel(b);
    expect(await closed()).toEqual(["10-10", "10-11", "10-12"]);
  });
});

describe("a site that hands out a new address", () => {
  it("keeps every night it closed until the new address was read", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    const next = "https://www.vrbo.com/icalendar/new.ics";
    calendars.set(next, ics(["2026-10-10", "2026-10-13"], ["2026-10-20", "2026-10-22"]));
    const found = await look(next);
    expect(
      await ana((tx) =>
        moveCalendarLink(deps(), tx, ORG, id, {
          ...found,
          name: "Vrbo, the new one",
          takeClosed: true,
        }),
      ),
    ).toBe(true);
    expect(await closed()).toEqual(["10-10", "10-11", "10-12", "10-20", "10-21"]);
    // from now on it is the new address that is read
    clock.advance("PT11M");
    calendars.set(next, ics(["2026-10-20", "2026-10-22"]));
    await read(id);
    expect(await closed()).toEqual(["10-20", "10-21"]);
    expect(calendars.asked.at(-1)).toBe(next);
  });

  it("does not read one calendar twice for the same listing", async () => {
    await link([["2026-10-10", "2026-10-13"]]);
    const other = await link([], { host: "calendar.google.com" });
    const taken = await look(address());
    await expect(
      ana((tx) =>
        moveCalendarLink(deps(), tx, ORG, other, { ...taken, name: "", takeClosed: true }),
      ),
    ).rejects.toMatchObject({ code: "calendar_linked" });
  });
});

describe("listings of the same rooms", () => {
  /** A villa and its two floors, each a listing of its own. */
  async function villa() {
    const [up, down] = [await newListing(), await newListing()];
    const r = await run((tx) =>
      combineListings({ clock }, tx, ORG, {
        wholeId: home.roomTypeId,
        parts: [up, down].map((l) => ({ partId: l.roomTypeId, units: 1 })),
        by: null,
      }),
    );
    if (!r.ok) throw new Error(r.problem);
    return { whole: home, up, down };
  }

  it("close and open together for a guest of another site", async () => {
    const { whole, up, down } = await villa();
    const id = await link([["2026-10-11", "2026-10-13"]], { at: up });
    expect(await closed(up)).toEqual(["10-11", "10-12"]);
    expect(await closed(whole)).toEqual(["10-11", "10-12"]);
    expect(await closed(down)).toEqual([]);
    show([["2026-10-12", "2026-10-13"]], VRBO, up);
    await read(id);
    expect(await closed(whole)).toEqual(["10-12"]);
  });

  it("see the family in the villa and the couple downstairs, whoever sold them", async () => {
    const { whole, up, down } = await villa();
    const b = await channel("2026-10-10", "2026-10-12", down);
    await link([["2026-10-11", "2026-10-13"]], { at: whole });
    expect(await closed(up)).toEqual(["10-11", "10-12"]);
    expect(await closed(down)).toEqual(["10-10", "10-11", "10-12"]);
    expect(await double(down)).toMatchObject([
      {
        nights: ["2026-10-11"],
        stays: [
          { bookingId: b.id, roomTypeId: down.roomTypeId },
          { bookingId: null, roomTypeId: whole.roomTypeId },
        ],
      },
    ]);
    await b.cancel();
    expect(await double(down)).toEqual([]);
    expect(await closed(down)).toEqual(["10-11", "10-12"]);
  });

  it("know their own nights coming back from the calendar of the other listing", async () => {
    const { whole, down } = await villa();
    const b = await channel("2026-10-10", "2026-10-12", down);
    // the villa's page over there read our calendar, where the ground floor closes it
    const id = await link([["2026-10-10", "2026-10-12", SHUT]], { at: whole, host: BOOKING });
    expect(await entries(id)).toMatchObject([{ outcome: "same", blockId: null }]);
    await b.cancel();
    expect(await closed(whole)).toEqual([]);
    expect(await closed(down)).toEqual([]);
  });

  it("show on the calendar who has the nights", async () => {
    const { whole, up, down } = await villa();
    await link([["2026-10-20", "2026-10-22"]], { at: whole });
    const r = await run((tx) =>
      loadStays(tx, {
        dateFrom: "2026-10-01",
        dateTo: "2026-10-31",
        propertyIds: [whole, up, down].map((l) => l.propertyId),
      }),
    );
    expect(r.stays).toEqual([]);
    expect(r.blocks).toEqual([]);
    expect(r.elsewhere).toMatchObject([
      {
        roomTypeId: whole.roomTypeId,
        from: "2026-10-20",
        to: "2026-10-22",
        link: { name: "Vrbo", site: "vrbo" },
      },
    ]);
    expect(r.taken.map((t) => [t.roomTypeId, t.from]).sort()).toEqual(
      [up, down].map((l) => [l.roomTypeId, "2026-10-20"]).sort(),
    );
    // the bar on the others is that guest too
    expect(r.taken[0]!.only).toMatchObject({
      bookingId: null,
      reason: null,
      entryId: r.elsewhere[0]!.id,
      link: { name: "Vrbo" },
    });
  });
});

describe("several rooms of a kind", () => {
  it("lose one room to each guest, and are full only when none is left", async () => {
    const flats = await newListing(3);
    await link(
      [
        ["2026-10-10", "2026-10-13"],
        ["2026-10-12", "2026-10-14"],
      ],
      { at: flats },
    );
    const left = async () =>
      (
        await query<{ n: number }>(
          sql`select available as n from availability_day where room_type_id = ${flats.roomTypeId} and date between '2026-10-10' and '2026-10-14' order by date`,
        )
      ).map((r) => r.n);
    expect(await left()).toEqual([2, 2, 1, 2, 3]);
    await byHand("2026-10-12", "2026-10-13", flats);
    expect(await left()).toEqual([2, 2, 0, 2, 3]);
    expect(await double(flats)).toEqual([]);
  });
});

describe("the reports", () => {
  /** Rooms there were to sell, and nights sold here, on some days of October. */
  const facts = async () => {
    await rollup(engine, ORG, "2026-10-01", "2026-10-31");
    return query<{ sold: number; rooms: number }>(
      sql`select rooms_sold as sold, rooms_available as rooms from agg_daily_kpi
          where property_id = ${home.propertyId} and date between '2026-10-09' and '2026-10-14' order by date`,
    );
  };

  it("do not count a night another site sold as one nobody wanted", async () => {
    await link([["2026-10-10", "2026-10-12"]]);
    expect((await facts()).map((f) => f.rooms)).toEqual([1, 0, 0, 1, 1, 1]);
  });

  it("tell a guest of the site from nights it only keeps closed", async () => {
    await link([
      ["2026-10-10", "2026-10-13"],
      ["2026-10-20", "2026-10-22", "Blocked"],
    ]);
    const owner = Id.next();
    const nothing = { model: {}, cleaningFees: {}, ownerStays: {}, payout: {}, vat: {} };
    await run(async (tx) => {
      await tx.insert(schema.owner).values({ id: owner, orgId: ORG, name: "Rui" });
      await tx.insert(schema.ownerAgreement).values({
        ...nothing,
        id: Id.next(),
        orgId: ORG,
        agreementKey: Id.next(),
        ownerId: owner,
        propertyId: home.propertyId,
        commissionBasis: "gross",
        currency: "EUR",
        effectiveFrom: "2026-01-01",
      });
    });
    const october = ["2026-10-01", "2026-10-31"] as const;
    const year = await run((tx) => loadYearNights(tx, home.propertyId, ...october));
    expect(year.blocked).toEqual([
      { reason: "linked_guest", nights: 3 },
      { reason: "calendar_link", nights: 2 },
    ]);
    // what the owner sees, and the front desk beside the only room there is
    expect(
      await run((tx) =>
        new DrizzleOwnerRepository(tx, ORG, crypto).portalBlocks(owner, ...october),
      ),
    ).toMatchObject([
      { dateFrom: "2026-10-10", site: "Vrbo", guest: true },
      { dateFrom: "2026-10-20", site: "Vrbo", guest: false },
    ]);
    const rack = await run((tx) =>
      new DrizzleReservationRepository(tx, ORG, crypto).roomRack(home.propertyId, ...october),
    );
    expect(rack[0]!.blocks.map((b) => b.reason).sort()).toEqual(["calendar_link", "linked_guest"]);
  });
});
