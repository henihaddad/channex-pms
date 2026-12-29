import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Id } from "@pms/core";
import type { BookingSpec } from "@pms/connectivity";
import {
  DrizzleAnalyticsRepository,
  DrizzleBookingEngineRepository,
  DrizzleGuestRepository,
  rawRows,
  sql,
  type AlertRow,
} from "@pms/db";
import { watchBarredGuests } from "./barred-guests.js";
import {
  createHold,
  enableDirectChannel,
  saveHoldGuest,
  searchProperty,
} from "./booking-engine.js";
import { confirmBooking } from "./checkout.js";
import { Bench, type Listing } from "./testing/bench.js";

/**
 * Spec 08 GST-5: a channel never asks whether a guest is welcome, so the host hears of it with the
 * booking; their own page does not take one. Every test has a guest of its own.
 */
let b: Bench;
let at: Listing;
const STAFF = Id.next();
const night = (n: number) => b.night(n);
type Who = NonNullable<BookingSpec["customer"]>;
const who = (surname: string, over: Partial<Who> = {}): Who => ({
  ...{ name: "Rolf", surname, email: `rolf@${surname.toLowerCase()}.example`, country: "DE" },
  ...over,
});

/** A guest of a channel from night `from` to `to`, counted from today, as the worker takes them in. */
async function book(customer: Who, from: number, to: number, otaName = "Booking.com") {
  const { bookingId: ref } = b.fake.emitBooking({
    ...{ propertyId: at.remote.property, roomTypeId: at.remote.room, ratePlanId: at.remote.plan },
    ...{ arrivalDate: night(from), departureDate: night(to), customer, otaName },
    days: Object.fromEntries(Array.from({ length: to - from }, (_, i) => [night(from + i), 9_000])),
  });
  await b.fake.flushWebhooks();
  await b.work();
  const [row] = await b.inOrg((tx) =>
    rawRows<{ id: string; person: string }>(
      tx,
      sql`select b.id, coalesce(g.same_as, g.id) as person from booking b join guest g on g.id = b.guest_id where b.channex_booking_id = ${ref}`,
    ),
  );
  return { ...row!, ref };
}
/** What the host does on the page of a guest, and what follows in the same breath. */
const say = (what: (guests: DrizzleGuestRepository) => Promise<unknown>) =>
  b.inOrg(async (tx) => {
    await what(new DrizzleGuestRepository(tx, b.orgId, b.crypto));
    return watchBarredGuests(tx, b.orgId, b);
  });
const bar = (person: string) =>
  say((g) => g.bar(person, { why: "Broke the door", by: STAFF, at: b.clock.now().toString() }));
const alerts = async (type: string): Promise<AlertRow[]> =>
  (await b.inOrg((tx) => new DrizzleAnalyticsRepository(tx, b.orgId).alerts("open"))).filter(
    (a) => a.type === type && a.propertyId === at.propertyId,
  );
const coming = async () =>
  (await alerts("barred_guest_booked")).map((a) => [a.key, a.severity, a.params?.["by"]]);

beforeAll(async () => {
  b = await Bench.open("barred-guests", 96_000);
});
afterAll(() => b.close());
beforeEach(async () => {
  await b.startAgain();
  at = await b.listing(`Loft ${Id.next()}`);
});

describe("a guest who is not wanted back books through a channel (GST-5)", () => {
  it("the host reads it with the booking, until it is cancelled or they decide to host them", async () => {
    const guest = who("Aberl");
    const first = await book(guest, 0, 2);
    // the stay that made them say it is no news, the next one is
    const later = await book(guest, 10, 12);
    expect(later.person).toBe(first.person);
    expect(await bar(first.person)).toEqual({ raised: 1, resolved: 0 });
    expect(await coming()).toEqual([[later.id, "critical", "guest"]]);
    expect(await bar(first.person)).toEqual({ raised: 0, resolved: 0 });

    // on another channel, under an address of its own: only the number says who it is
    const mine = { phone: "+49 171 555 01 23" };
    const elsewhere = await book(who("Aberl", { email: "x1@guest.booking.com", ...mine }), 14, 15);
    expect(new Set(await coming())).toEqual(
      new Set([
        [later.id, "critical", "guest"],
        [elsewhere.id, "warning", "name"],
      ]),
    );
    b.fake.cancelBooking(later.ref);
    await b.fake.flushWebhooks();
    await b.work();
    expect(await coming()).toEqual([[elsewhere.id, "warning", "name"]]);

    const [alert] = await alerts("barred_guest_booked");
    // it names the place and the day, and never who or why
    expect(`${alert!.title} ${alert!.detail} ${JSON.stringify(alert!.params)}`).not.toMatch(
      /Aberl|Rolf|door/,
    );
    await b.inOrg((tx) =>
      new DrizzleAnalyticsRepository(tx, b.orgId).setAlertState(alert!.id, "actioned", STAFF),
    );
    await b.runOnTime("alerts.compute");
    expect(await coming()).toEqual([]);
  });

  it("is over when they are welcome again, and once the day of arrival is behind", async () => {
    const guest = who("Bintner");
    const { person } = await book(guest, 0, 1);
    await bar(person);
    const next = await book(guest, 5, 6);
    expect(await coming()).toEqual([[next.id, "critical", "guest"]]);
    expect(await say((g) => g.welcomeBack(person))).toEqual({ raised: 0, resolved: 1 });
    expect(await coming()).toEqual([]);

    await bar(person);
    expect(await coming()).toEqual([[next.id, "critical", "guest"]]);
    // they are in, or did not come
    b.clock.advance({ hours: 24 * 6 });
    await b.runOnTime("alerts.compute");
    expect(await coming()).toEqual([]);
  });

  it("nobody else's booking is looked at", async () => {
    const { person } = await book(who("Czerny"), 0, 1);
    await bar(person);
    await book(who("Dorn"), 3, 4);
    // the same surname and another first name is not even the same name
    await book(who("Czerny", { name: "Jutta", email: "jutta@else.example" }), 5, 6);
    expect(await coming()).toEqual([]);
  });
});

describe("a guest who is not wanted back on the host's own page (GST-5)", () => {
  type Typed = Parameters<typeof saveHoldGuest>[4];
  const typed = (over: Pick<Typed, "name" | "surname" | "email">): Typed => ({
    ...{ phone: null, language: "de", requests: null },
    ...over,
  });
  const deps = () => b.worker;
  const hold = (from: number, to: number): Promise<string> =>
    b.inOrg(async (tx) => {
      const r = await createHold(deps(), tx, b.orgId, {
        ...{ propertyId: at.propertyId, roomTypeId: at.room, ratePlanId: at.plan },
        ...{ arrivalDate: night(from), departureDate: night(to), adults: 2, children: 0 },
        ...{ childAges: [], extras: [], promoCode: null, locale: "de" },
      });
      return r.holdId;
    });
  const details = (
    id: string,
    said: { name: string; surname: string; email: string },
    news = false,
  ) => b.inOrg((tx) => saveHoldGuest(deps(), tx, b.orgId, id, typed(said), news));
  const forSale = async (from: number, to: number) => {
    const search = await b.inOrg((tx) =>
      searchProperty(deps(), tx, b.orgId, at.propertyId, {
        ...{ arrivalDate: night(from), departureDate: night(to), adults: 2, children: 0 },
      }),
    );
    return search.offers.some((o) => o.available > 0);
  };
  const confirm = async (holdId: string): Promise<string> => {
    const r = await confirmBooking(
      deps(),
      b.orgId,
      { holdId, paymentMethodToken: "tok_visa" },
      b.inOrg,
    );
    if (r.state !== "confirmed") throw new Error(r.state);
    return r.bookingId;
  };
  const tries = async () => (await alerts("barred_guest_refused")).map((a) => a.params);

  it("is not taken, the nights are free again, and the host hears of it once", async () => {
    await b.inOrg((tx) => enableDirectChannel(deps(), tx, b.orgId, at.propertyId, true));
    const { person } = await book(who("Eckl"), 0, 1);
    await bar(person);
    const said = { name: "Rolf", surname: "Eckl", email: "ROLF@eckl.example" };
    const id = await hold(3, 5);
    expect(await forSale(3, 5)).toBe(false);
    expect(await details(id, said)).toBe(false);
    // the job that gives rooms back runs every minute
    await b.runOnTime("holds.expire");
    expect(await forSale(3, 5)).toBe(true);
    // nothing of what they typed stays behind, and nobody can pay for it
    const left = await b.inOrg((tx) =>
      new DrizzleBookingEngineRepository(tx, b.orgId, b.crypto).hold(id),
    );
    expect(left).toMatchObject({ state: "expired", guest: null, bookingId: null });
    await expect(confirm(id)).rejects.toThrow(/missing/);
    // the same address under another name is still theirs
    expect(await details(await hold(7, 8), { ...said, name: "Hanna", surname: "Voss" })).toBe(
      false,
    );
    const on = night(0);
    expect(await tries()).toEqual([
      expect.objectContaining({ arrival: night(7), departure: night(8), on }),
    ]);

    // a name alone may be somebody else's: they can book, and the host has a look
    const other = await hold(3, 5);
    expect(await details(other, { ...said, email: "rolf.eckl@else.example" })).toBe(true);
    const bookingId = await confirm(other);
    await b.work();
    expect(await coming()).toEqual([[bookingId, "warning", "name"]]);

    b.clock.advance({ hours: 24 * 15 });
    await b.runOnTime("alerts.compute");
    expect(await tries()).toEqual([]);
  });

  it("and whoever asked for news when booking there gets some", async () => {
    await b.inOrg((tx) => enableDirectChannel(deps(), tx, b.orgId, at.propertyId, true));
    const take = async (from: number, surname: string, news: boolean) => {
      const id = await hold(from, from + 1);
      const said = { name: "Rolf", surname, email: `rolf@${surname}.example` };
      expect(await details(id, said, news)).toBe(true);
      const bookingId = await confirm(id);
      return b.inOrg(async (tx) => {
        const guests = new DrizzleGuestRepository(tx, b.orgId, b.crypto);
        const [g] = await rawRows<{ id: string }>(
          tx,
          sql`select guest_id as id from booking where id = ${bookingId}`,
        );
        const [row] = await guests.of([(await guests.personOf(g!.id))!], night(0));
        return row!.news;
      });
    };
    expect(await take(3, "Fink", true)).toBe(true);
    expect(await take(6, "Gruber", false)).toBe(false);
    // who has said yes once does not take it back by leaving the box empty
    expect(await take(9, "Fink", false)).toBe(true);
  });
});
