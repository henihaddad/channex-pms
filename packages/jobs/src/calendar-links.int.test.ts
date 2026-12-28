import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { calendarAddress, FakeCalendarReader, Id, LocalDate, type DomainEvent } from "@pms/core";
import {
  DrizzleAnalyticsRepository,
  DrizzleCalendarLinkRepository,
  DrizzleDoubleBookingRepository,
  DrizzleOperationsRepository,
  loadStays,
  saveCombinedParts,
  sql,
} from "@pms/db";
import { fullNights, ifCombined, recomputeAvailability } from "./availability.js";
import {
  closeCalendarLink,
  fetchCalendar,
  forgetOldCalendarEntries,
  moveCalendarLink,
  openCalendarLink,
  readCalendarLink,
  readDueCalendars,
} from "./calendar-links.js";
import { findDoubleBookings } from "./double-bookings.js";
import { openTestHouse, type Listing } from "./house.fixtures.js";
import { replanProperty } from "./operations.js";
import { stayExtras } from "./stay-offers.js";

let h: Awaited<ReturnType<typeof openTestHouse>>;
const calendars = new FakeCalendarReader();
beforeAll(async () => {
  h = await openTestHouse("calendars");
}, 60_000);
afterAll(() => h.close());

let home: Listing;
let nth = 0;
beforeEach(async () => {
  h.clock.set("2026-10-01T09:00:00Z");
  home = await h.newListing();
  nth++;
});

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

const deps = () => ({ db: h.handle.db, log: h.log, calendars, ...h.deps() });
const address = (host = "www.vrbo.com") => `https://${host}/icalendar/${String(nth)}.ics`;
const show = (...events: Event[]) => calendars.set(address(), ics(...events));

/** Links the listing with a site's calendar, as the form does. */
async function link(
  events: Event[],
  o: { host?: string; takeClosed?: boolean; at?: Listing } = {},
): Promise<string> {
  const a = calendarAddress(address(o.host));
  if (!a.ok) throw new Error(a.problem);
  calendars.set(a.url, ics(...events));
  const at = o.at ?? home;
  const fetched = await fetchCalendar(deps(), { ...a, timezone: "Europe/Lisbon" });
  if (!fetched.ok || "unchanged" in fetched) throw new Error("not read");
  return h.run((tx) =>
    openCalendarLink(deps(), tx, h.ORG, {
      ...a,
      ...at,
      name: "",
      takeClosed: o.takeClosed ?? true,
      reading: fetched.reading,
    }),
  );
}
const read = (id: string, o = {}) => readCalendarLink(deps(), h.ORG, id, { anyTime: true, ...o });

/** What the page behind an address holds, as the form reads it before anything is saved. */
async function look(url: string) {
  const a = calendarAddress(url);
  if (!a.ok) throw new Error(a.problem);
  const fetched = await fetchCalendar(deps(), { ...a, timezone: "Europe/Lisbon" });
  if (!fetched.ok || "unchanged" in fetched) throw new Error("not read");
  return { ...a, reading: fetched.reading };
}

/** Nights somebody on the team closes. */
async function block(
  at: Listing,
  dateFrom: string,
  dateTo: string,
  o: { reason?: string; keptFor?: string } = {},
): Promise<string> {
  const id = Id.next();
  await h.run(async (tx) => {
    await new DrizzleOperationsRepository(tx, h.ORG).insertBlock({
      id,
      ...at,
      unitId: null,
      dateFrom,
      dateTo,
      reason: "owner_stay",
      reducesAvailability: true,
      ...o,
    });
    await recomputeAvailability(
      tx,
      h.ORG,
      at.propertyId,
      at.roomTypeId,
      dateFrom,
      LocalDate.parse(dateTo).minusDays(1).toString(),
      h.clock.now().epochMilliseconds,
      "block",
    );
  });
  return id;
}

/** Nights with nothing left, as the channels are told. */
const closed = async (l = home): Promise<string[]> =>
  (
    await h.query<{ date: string }>(
      sql`select date::text from availability_day where room_type_id = ${l.roomTypeId} and available = 0 order by date`,
    )
  ).map((r) => r.date.slice(5));
const entries = (id: string) =>
  h.run((tx) => new DrizzleCalendarLinkRepository(tx, h.ORG, h.crypto).entries(id));
const notices = (events: DomainEvent[], kind: string) =>
  events
    .filter((e) => e.type === `notify.${kind}`)
    .map((e) => e.payload as { params: Record<string, string>; propertyId: string })
    .filter((n) => n.propertyId === home.propertyId);
const alerts = async (type: string) =>
  (await h.run((tx) => new DrizzleAnalyticsRepository(tx, h.ORG).alerts("open"))).filter(
    (a) => a.type === type && a.propertyId === home.propertyId,
  );
/** Whatever the test does with the clock, the nights are counted from here. */
const OCTOBER_1 = { today: () => LocalDate.parse("2026-10-01") };
const double = async () => {
  const mine = [home.roomTypeId];
  const all = await h.run((tx) => findDoubleBookings(tx, h.ORG, h.crypto, OCTOBER_1));
  return all.filter((d) => mine.includes(d.listingId));
};

const cancel = async (id: string, arrivalDate: string, departureDate: string) => {
  await h.change(id, { status: "cancelled", arrivalDate, departureDate });
  await h.work();
};

describe("a linked calendar", () => {
  it("closes the nights of a guest on the other site, and opens them when they cancel", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    expect(await closed()).toEqual(["10-10", "10-11", "10-12"]);
    // the dates moved: never a moment in which the nights in common are open
    show(["2026-10-11", "2026-10-15"]);
    expect(await read(id)).toMatchObject({ state: "applied", added: 1, removed: 1 });
    expect(await closed()).toEqual(["10-11", "10-12", "10-13", "10-14"]);
    show(["2026-10-20", "2026-10-21"]);
    await read(id);
    expect(await closed()).toEqual(["10-20"]);
    // and the channels hear of every change
    expect((await h.work()).some((e) => e.type === "ari.changed")).toBe(true);
  });

  it("changes nothing when the site has nothing new", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    const versions = () =>
      h.query(
        sql`select date::text, version from availability_day where room_type_id = ${home.roomTypeId} order by date`,
      );
    const before = await versions();
    expect(await read(id)).toMatchObject({ added: 0, removed: 0, changed: false });
    // the same calendar written anew, with new ids
    show(["2026-10-10", "2026-10-13"]);
    expect(await read(id)).toMatchObject({ added: 0, removed: 0, changed: false });
    expect(await versions()).toEqual(before);
  });

  it("keeps the nights it knows when the site has trouble, and says so in time", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    calendars.set(address(), { problem: "busy" });
    expect(await read(id)).toEqual({ state: "problem", problem: "busy" });
    h.clock.advance("PT2H");
    await read(id);
    expect(await alerts("calendar_unreadable")).toEqual([]);
    h.clock.advance("PT2H");
    await read(id);
    await read(id);
    expect(await closed()).toEqual(["10-10", "10-11", "10-12"]);
    expect(await alerts("calendar_unreadable")).toHaveLength(1);
    expect(notices(await h.work(), "calendar_unreadable").map((n) => n.params.site)).toEqual([
      "Vrbo",
    ]);
    show(["2026-10-10", "2026-10-13"]);
    await read(id);
    expect(await alerts("calendar_unreadable")).toEqual([]);
  });

  it("does not open everything because a calendar is suddenly empty", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    show();
    expect(await read(id)).toMatchObject({ state: "waiting" });
    h.clock.advance("PT30M");
    expect(await read(id)).toMatchObject({ state: "waiting" });
    expect(await closed()).toHaveLength(3);
    // it was a hiccup
    show(["2026-10-10", "2026-10-13"]);
    expect(await read(id)).toMatchObject({ state: "applied", changed: false });
    // this time it stays empty
    show();
    await read(id);
    h.clock.advance("PT61M");
    expect(await read(id)).toMatchObject({ state: "applied", removed: 1 });
    expect(await closed()).toEqual([]);
  });

  it("opens the nights at once when the host says that nobody is left", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    show();
    await read(id);
    expect(await read(id, { believeEmpty: true })).toMatchObject({ removed: 1 });
    expect(await closed()).toEqual([]);
  });

  it("leaves nights the site only keeps closed open, when the host wants that", async () => {
    const events: Event[] = [
      ["2026-10-10", "2026-10-12"],
      ["2026-10-20", "2026-10-25", "Blocked"],
    ];
    await link(events, { takeClosed: false });
    expect(await closed()).toEqual(["10-10", "10-11"]);
  });

  it("frees its nights when the link is removed, and only its own", async () => {
    await h.direct("2026-10-12", "2026-10-14");
    const id = await link([
      ["2026-10-05", "2026-10-07"],
      ["2026-10-10", "2026-10-13", "Blocked"],
    ]);
    expect(await closed()).toEqual(["10-05", "10-06", "10-10", "10-11", "10-12", "10-13"]);
    await h.run((tx) => closeCalendarLink(deps(), tx, h.ORG, id));
    expect(await closed()).toEqual(["10-12", "10-13"]);
    expect(await read(id)).toEqual({ state: "skipped" });
    // the same calendar can be linked again
    await link([["2026-10-05", "2026-10-07"]]);
    await expect(link([["2026-10-05", "2026-10-07"]])).rejects.toThrow("already reads");
  });

  it("plans the cleaning after a guest it only knows from the calendar", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    const cleans = () =>
      h.query<{ date: string; state: string }>(
        sql`select date::text, state from turnover_task where property_id = ${home.propertyId} order by date`,
      );
    expect(await cleans()).toEqual([{ date: "2026-10-13", state: "planned" }]);
    show(["2026-10-10", "2026-10-14"]);
    await read(id);
    expect(await cleans()).toEqual([
      { date: "2026-10-13", state: "cancelled" },
      { date: "2026-10-14", state: "planned" },
    ]);
  });

  it("is read when its turn has come, and not before", async () => {
    await link([["2026-10-10", "2026-10-13"]]);
    const mine = () => calendars.asked.filter((u) => u === address()).length;
    const before = mine();
    await readDueCalendars(deps());
    expect(mine()).toBe(before);
    h.clock.advance("PT11M");
    show(["2026-10-10", "2026-10-12"]);
    const r = await readDueCalendars(deps());
    expect(r.changed).toContainEqual({ orgId: h.ORG, propertyId: home.propertyId });
    expect(mine()).toBe(before + 1);
    await readDueCalendars(deps());
    expect(mine()).toBe(before + 1);
  });

  it("forgets what is long over", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    h.clock.set("2027-02-01T09:00:00Z");
    await forgetOldCalendarEntries(deps());
    expect(await entries(id)).toEqual([]);
  });

  it("does not tell a site its own nights, and does tell it all the others", async () => {
    await h.direct("2026-10-12", "2026-10-14");
    const id = await link([["2026-10-05", "2026-10-07"]]);
    const full = await h.run((tx) =>
      fullNights(tx, home.roomTypeId, {
        from: "2026-10-01",
        to: "2026-10-31",
        nowIso: h.clock.now().toString(),
        exceptLinkId: id,
      }),
    );
    expect([...full]).toEqual(["2026-10-12", "2026-10-13"]);
  });
});

describe("two guests for one bed", () => {
  it("are told about at once, whichever way the second one came", async () => {
    await h.direct("2026-10-10", "2026-10-13");
    await link([["2026-10-12", "2026-10-15"]]);
    const [d] = await double();
    expect(d).toMatchObject({ from: "2026-10-12", to: "2026-10-13" });
    expect(d!.claims.map((c) => c.kind)).toEqual(["booking", "calendar"]);
    expect(await alerts("double_booking")).toMatchObject([{ severity: "critical" }]);
    const told = notices(await h.work(), "double_booking");
    expect(told).toHaveLength(1);
    expect(told[0]!.params).toEqual({
      property: `Chiado Loft ${String(nth)}`,
      from: "2026-10-12",
      to: "2026-10-13",
    });
  });

  it("are not told about twice, and the alarm ends when one of them cancels", async () => {
    const id = await link([["2026-10-12", "2026-10-15"]]);
    // an old price list: the channel sold the nights before it heard that they were gone
    const { id: b } = await h.channel("2026-10-14", "2026-10-16");
    expect(notices(await h.work(), "double_booking")).toHaveLength(1);
    expect((await entries(id))[0]).toMatchObject({ outcome: "clash", stayId: b });
    show(["2026-10-12", "2026-10-15", "Reserved - Ana"]);
    await read(id);
    expect(notices(await h.work(), "double_booking")).toEqual([]);
    show(["2026-10-12", "2026-10-14"]);
    await read(id);
    expect(await alerts("double_booking")).toEqual([]);
    expect(await double()).toEqual([]);
  });

  it("are one guest when somebody says so", async () => {
    const b = await h.direct("2026-10-10", "2026-10-13");
    const id = await link([["2026-10-11", "2026-10-13"]]);
    expect(await double()).toHaveLength(1);
    const [e] = await entries(id);
    await h.run(async (tx) => {
      const repo = new DrizzleCalendarLinkRepository(tx, h.ORG, h.crypto);
      await repo.settle(e!.id, b, h.clock.now().toString());
    });
    await read(id);
    expect(await double()).toEqual([]);
    expect((await entries(id))[0]).toMatchObject({ outcome: "same", settled: true });
  });

  it("does not call our own nights coming back a second guest", async () => {
    const b = await h.direct("2026-10-10", "2026-10-13");
    // Booking.com read our calendar and closed the same nights
    const id = await link([["2026-10-10", "2026-10-13", "CLOSED - Not available"]], {
      host: "ical.booking.com",
    });
    expect(await double()).toEqual([]);
    // the guest cancels here: the nights are open at once, though the site still has them closed
    await cancel(b, "2026-10-10", "2026-10-13");
    expect(await closed()).toEqual([]);
    expect((await entries(id))[0]).toMatchObject({ outcome: "same" });
    // two days later it is clear that the site has its own reasons
    h.clock.advance("PT49H");
    await read(id);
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
      await h.run((tx) =>
        moveCalendarLink(deps(), tx, h.ORG, id, { ...found, name: "Vrbo, the new one" }),
      ),
    ).toBe(true);
    expect(await closed()).toEqual(["10-10", "10-11", "10-12", "10-20", "10-21"]);
    // from now on it is the new address that is read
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
      h.run((tx) => moveCalendarLink(deps(), tx, h.ORG, other, { ...taken, name: "" })),
    ).rejects.toMatchObject({ code: "calendar_linked" });
  });
});

describe("a way out of a double booking", () => {
  const doubles = <T>(fn: (r: DrizzleDoubleBookingRepository) => Promise<T>) =>
    h.run((tx) => fn(new DrizzleDoubleBookingRepository(tx, h.ORG, h.crypto)));

  it("knows who wants the bed: from here, from another site, or somebody who closed it", async () => {
    const b = await h.direct("2026-10-10", "2026-10-13");
    await link([["2026-10-11", "2026-10-14", "Reserved - Ana P"]]);
    const [d] = await double();
    const [here, there] = d!.claims;
    expect(await doubles((r) => r.bookings([here!.id]))).toMatchObject([
      { bookingId: b, guest: "Marta Reis", adults: 2, children: 0, paidMinor: 30_000 },
    ]);
    expect(await doubles((r) => r.calendarGuests([there!.id]))).toMatchObject([
      { site: "vrbo", name: "Vrbo", summary: "Reserved - Ana P" },
    ]);
    const closedBy = await block(home, "2026-10-20", "2026-10-22");
    expect(await doubles((r) => r.closedNights([closedBy]))).toEqual([
      { id: closedBy, reason: "owner_stay", note: null },
    ]);
  });

  it("offers homes that are free on every night, with the price and how far away they are", async () => {
    const town = { city: `Ericeira ${String(nth)}` };
    const booked = await h.newListing({ address: town });
    const near = await h.newListing({ address: { city: town.city.toUpperCase() } });
    const far = await h.newListing({ address: { city: "Faro" } });
    const busy = await h.newListing({ address: town });
    await h.direct("2026-10-12", "2026-10-14"); // in the last listing made
    const unsold = await h.newListing({ address: town });
    await h.run((tx) =>
      tx.execute(
        sql`update rate_day set values = values || '{"stopSell": true}'::jsonb where rate_plan_id = ${unsold.ratePlanId} and date = '2026-10-11'`,
      ),
    );
    const free = await doubles((r) =>
      r.freeListings({
        listingId: booked.roomTypeId,
        from: "2026-10-10",
        to: "2026-10-13",
        except: [home.roomTypeId],
      }),
    );
    const mine = [home, booked, near, far, busy, unsold].map((l) => l.roomTypeId);
    expect(
      free
        .filter((f) => mine.includes(f.listingId))
        .map((f) => [f.listingId, f.near, f.priceMinor]),
    ).toEqual([
      [near.roomTypeId, "same_town", 30_000],
      [far.roomTypeId, "elsewhere", 30_000],
    ]);
  });

  it("keeps a home free for somebody until it is let go", async () => {
    const b = await h.direct("2026-10-10", "2026-10-13");
    await link([["2026-10-11", "2026-10-14"]]);
    const claim = (await double())[0]!.claims.find((c) => c.kind === "booking")!;
    const other = await h.newListing();
    const kept = async () =>
      (await doubles((r) => r.kept("2026-10-01"))).filter((k) => k.roomTypeId === other.roomTypeId);
    const id = await block(other, "2026-10-10", "2026-10-13", {
      reason: "rebooking",
      keptFor: claim.id,
    });
    expect(await closed(other)).toEqual(["10-10", "10-11", "10-12"]);
    expect(await kept()).toMatchObject([
      { blockId: id, keptFor: claim.id, bookingId: b, guest: "Marta Reis", from: "2026-10-10" },
    ]);
    // the guest cancels: nobody is left to keep it for, and the page can say so
    await h.change(b, {
      status: "cancelled",
      arrivalDate: "2026-10-10",
      departureDate: "2026-10-13",
    });
    expect(await kept()).toMatchObject([{ blockId: id, bookingId: null, guest: null }]);
    await h.run((tx) => new DrizzleOperationsRepository(tx, h.ORG).cancelBlock(id));
    expect(await kept()).toEqual([]);
  });

  it("does not let anybody open the nights of another site's guest by hand", async () => {
    const id = await link([["2026-10-10", "2026-10-13"]]);
    const mine = await block(home, "2026-10-20", "2026-10-21");
    const guest = (await entries(id))[0]!.blockId!;
    const open = (block: string) =>
      h.run((tx) =>
        new DrizzleOperationsRepository(tx, h.ORG).cancelBlock(block, { byHand: true }),
      );
    expect(await open(guest)).toBeNull();
    expect(await open(mine)).toMatchObject({ dateFrom: "2026-10-20" });
    expect(
      await h.query(
        sql`select id from unit_block where property_id = ${home.propertyId} and cancelled_at is null`,
      ),
    ).toEqual([{ id: guest }]);
  });
});

describe("closed nights stay closed", () => {
  it("when a booking next to them comes and goes", async () => {
    await block(home, "2026-10-10", "2026-10-12");
    // a channel sold them before it heard, and the guest cancels
    const { remote } = await h.channel("2026-10-09", "2026-10-12");
    await h.work();
    expect(await closed()).toEqual(["10-09", "10-10", "10-11"]);
    h.fake.cancelBooking(remote);
    await h.ingest();
    await h.work();
    expect(await closed()).toEqual(["10-10", "10-11"]);
  });
});

describe("combined listings", () => {
  it("close and open together, for bookings, closed nights and other calendars", async () => {
    const villa = home;
    const up = await h.newListing();
    const down = await h.newListing();
    await h.run((tx) =>
      saveCombinedParts(tx, h.ORG, villa.roomTypeId, [
        { partId: up.roomTypeId, needs: 1 },
        { partId: down.roomTypeId, needs: 1 },
      ]),
    );
    // the last listing made is where the helpers book
    const b = await h.direct("2026-10-10", "2026-10-12");
    expect(await closed(down)).toEqual(["10-10", "10-11"]);
    expect(await closed(villa)).toEqual(["10-10", "10-11"]);
    expect(await closed(up)).toEqual([]);
    await link([["2026-10-11", "2026-10-13"]], { at: villa });
    expect(await closed(up)).toEqual(["10-11", "10-12"]);
    expect(await closed(down)).toEqual(["10-10", "10-11", "10-12"]);
    // the family in the villa and the couple downstairs want the same night
    const found = await h.run((tx) => findDoubleBookings(tx, h.ORG, h.crypto, OCTOBER_1));
    const mine = found.filter((d) => d.listingId === down.roomTypeId);
    expect(mine).toMatchObject([{ from: "2026-10-11", to: "2026-10-12" }]);
    await cancel(b, "2026-10-10", "2026-10-12");
    expect(await closed(down)).toEqual(["10-11", "10-12"]);
    expect(await closed(villa)).toEqual(["10-11", "10-12"]);
  });

  /** A villa and its two floors, each a listing of its own; the helpers book in the last one. */
  async function villa(combined = true) {
    const [up, down] = [await h.newListing(), await h.newListing()];
    const parts = [up, down].map((l) => ({ partId: l.roomTypeId, needs: 1 }));
    if (combined) await h.run((tx) => saveCombinedParts(tx, h.ORG, home.roomTypeId, parts));
    return { whole: home, up, down, parts };
  }

  it("say beforehand exactly what will close, and who is booked twice then", async () => {
    const { whole, up, down, parts } = await villa(false);
    await h.direct("2026-10-10", "2026-10-12"); // the ground floor
    await link([["2026-10-11", "2026-10-14"]], { at: whole });
    await block(up, "2026-10-20", "2026-10-21");
    const all = [whole, up, down];
    const before = await Promise.all(all.map((l) => closed(l)));
    const wanted = parts.map((p) => ({ wholeId: whole.roomTypeId, ...p }));
    const said = await h.run((tx) =>
      ifCombined(tx, {
        from: "2026-10-01",
        to: "2026-11-20",
        nowIso: h.clock.now().toString(),
        around: [whole.roomTypeId],
        parts: wanted,
      }),
    );
    const then = await h.run((tx) => findDoubleBookings(tx, h.ORG, h.crypto, OCTOBER_1, wanted));
    expect(
      then
        .filter((d) => all.some((l) => l.roomTypeId === d.listingId))
        .map((d) => [d.from, d.to, d.claims.length]),
    ).toEqual([["2026-10-11", "2026-10-12", 2]]);

    await h.run(async (tx) => {
      await saveCombinedParts(tx, h.ORG, whole.roomTypeId, parts);
      await recomputeAvailability(
        tx,
        h.ORG,
        whole.propertyId,
        whole.roomTypeId,
        "2026-10-01",
        "2026-11-20",
        h.clock.now().epochMilliseconds,
        "combined_listing",
      );
    });
    for (const [i, l] of all.entries()) {
      const now = await closed(l);
      const change = said.find((x) => x.listingId === l.roomTypeId);
      expect(now.filter((d) => !before[i]!.includes(d))).toEqual(
        (change?.closes ?? []).map((d) => d.slice(5)),
      );
      expect(change?.opens ?? []).toEqual([]);
    }
    expect(await closed(whole)).toEqual(["10-10", "10-11", "10-12", "10-13", "10-20"]);
    expect(await closed(down)).toEqual(["10-10", "10-11", "10-12", "10-13"]);
  });

  it("show on the calendar who has the nights a listing cannot sell", async () => {
    const { whole, up, down } = await villa();
    const b = await h.direct("2026-10-10", "2026-10-12"); // the ground floor
    await link([["2026-10-20", "2026-10-22"]], { at: whole });
    const r = await h.run((tx) =>
      loadStays(tx, {
        dateFrom: "2026-10-01",
        dateTo: "2026-10-31",
        propertyIds: [whole, up, down].map((l) => l.propertyId),
      }),
    );
    // a guest of another site is a guest, not a closed night
    expect(r.stays.map((s) => [s.roomTypeId, s.bookingId, s.otaName])).toEqual([
      [down.roomTypeId, b, "staff"],
      [whole.roomTypeId, null, "Vrbo"],
    ]);
    const seen = r.blocks.map((x) => [x.roomTypeId, x.from, x.reason, x.site]);
    expect(seen.map((x) => x.slice(0, 3))).toEqual(
      expect.arrayContaining([
        [whole.roomTypeId, "2026-10-10", "combined"],
        [up.roomTypeId, "2026-10-20", "combined"],
        [down.roomTypeId, "2026-10-20", "combined"],
      ]),
    );
    expect(seen).toHaveLength(3);
    const names = await h.query<{ id: string; title: string }>(
      sql`select rt.id, p.title from room_type rt join property p on p.id = rt.property_id`,
    );
    const name = (l: Listing) => names.find((n) => n.id === l.roomTypeId)!.title;
    expect(seen.find((x) => x[0] === whole.roomTypeId)![3]).toBe(name(down));
    expect(seen.find((x) => x[0] === up.roomTypeId)![3]).toBe(name(whole));
  });

  it("have the whole house clean for whoever comes to one of its floors", async () => {
    const { whole, down } = await villa();
    const plan = async (at: Listing) =>
      h.query<{ date: string; type: string; same: boolean; until: string; next: string | null }>(
        sql`select t.date::text, t.type, t.is_same_day as same, t.window_to as until, t.arriving_booking_id as next
            from turnover_task t where t.unit_id = ${at.unitId} and t.state <> 'cancelled' order by t.date`,
      );
    h.use(whole);
    await h.direct("2026-10-10", "2026-10-12"); // a family has the villa until the 12th
    expect(await plan(whole)).toMatchObject([
      { date: "2026-10-12", type: "departure", same: false, next: null },
    ]);
    h.use(down);
    const couple = await h.direct("2026-10-12", "2026-10-14"); // and a couple comes that day
    const [clean, ...more] = await plan(whole);
    expect(more).toEqual([]);
    expect(clean).toMatchObject({
      date: "2026-10-12",
      type: "changeover",
      same: true,
      next: couple,
    });
    expect(clean!.until < "23:59").toBe(true);
    // the clean after the couple is their own flat's
    expect(await plan(down)).toMatchObject([{ date: "2026-10-14", type: "departure" }]);
    // the floors are not sold with the house any more: nobody is waiting for the villa
    await h.run(async (tx) => {
      await saveCombinedParts(tx, h.ORG, whole.roomTypeId, []);
      await replanProperty(
        { ...h.deps(), db: h.handle.db, log: h.log },
        tx,
        h.ORG,
        whole.propertyId,
      );
    });
    expect(await plan(whole)).toMatchObject([
      { date: "2026-10-12", type: "departure", same: false, until: "23:59", next: null },
    ]);
  });

  it("promise a guest no hours next to a night on which the house is taken", async () => {
    const { whole, down } = await villa();
    h.use(down);
    const b = await h.direct("2026-10-12", "2026-10-14");
    const early = async () => (await h.run((tx) => stayExtras(h.deps(), tx, h.ORG, b)))!.row.stay;
    const alone = await early();
    h.use(whole);
    await h.direct("2026-10-10", "2026-10-12"); // the villa is full the night before
    const after = await early();
    expect(alone.before.blocked).toBe(false);
    expect(after.before.blocked).toBe(true);
    expect(after.after.blocked).toBe(false);
  });
});
