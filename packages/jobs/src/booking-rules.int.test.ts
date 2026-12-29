import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  createProperty,
  FakeClock,
  FakePaymentProvider,
  Id,
  NO_BOOKING_RULES,
  type BookingRules,
  type Crypto,
} from "@pms/core";
import { createTestDb } from "@pms/db/testing";
import {
  asSystem,
  DrizzleBookingRulesRepository,
  DrizzlePropertyRepository,
  rawRows,
  schema,
  sql,
  withoutTenant,
  type DbHandle,
  type Tx,
} from "@pms/db";
import { createLogger } from "@pms/runtime";
import {
  freeForGuest,
  moveBookingRules,
  recountNights,
  rulesEffect,
  saveBookingRules,
} from "./availability.js";
import {
  bookingDays,
  createHold,
  enableDirectChannel,
  searchPortfolio,
  searchProperty,
  type EngineDeps,
} from "./booking-engine.js";
import { expireHolds } from "./checkout.js";
import { extendHorizons } from "./horizon.js";
import { bookStaffStay, priceStaffStay } from "./staff-booking.js";

/**
 * Booking rules (spec 06 §6.4): how late and how far ahead guests may book, the nights that stay
 * free between two stays and the rooms kept for the host's own site, in our own availability, so
 * every channel and the website follow them, while the host can still book any free room.
 */
let handle: DbHandle;
const ORG = Id.next();
const log = createLogger({ level: "silent", service: "test" });
const START = "2026-06-01T09:00:00Z";
const clock = new FakeClock(START);
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  fingerprint: (x: string) => `f:${x}`,
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
let deps: EngineDeps;
interface Place {
  id: string;
  roomTypeId: string;
  ratePlanId: string;
}
let flat: Place;
let hotel: Place;

const run = <T>(fn: (tx: Tx) => Promise<T>) => asSystem(handle.db, ORG, fn);
const nowMs = () => clock.now().epochMilliseconds;

/** Save rules the way the screen does: stored, then every night counted again. */
const rules = (place: Place, r: Partial<BookingRules>) =>
  run(async (tx) => {
    await new DrizzleBookingRulesRepository(tx, ORG).save(
      place.id,
      { ...NO_BOOKING_RULES, ...r },
      ORG,
    );
    await recountNights(tx, ORG, place.id, nowMs(), "booking_rules");
  });

interface Night {
  date: string;
  available: number;
  kept: number;
  why: string | null;
  direct: number;
  channels: number;
  version: number;
}
const nights = (place: Place, from: string, to: string) =>
  run((tx) =>
    rawRows<Night>(
      tx,
      sql`select to_char(date, 'MM-DD') as date, available, kept, kept_why as why, open_direct as direct, open_channels as channels, version
          from availability_day where room_type_id = ${place.roomTypeId} and date between ${from} and ${to} order by availability_day.date`,
    ),
  );
/** Free rooms, offered to guests on the website, offered on the channels, and why not. */
const offer = async (place: Place, from: string, to: string) =>
  (await nights(place, from, to)).map((n) => [n.date, n.available, n.direct, n.channels, n.why]);

const stay = (place: Place, arrivalDate: string, departureDate: string) => ({
  propertyId: place.id,
  roomTypeId: place.roomTypeId,
  ratePlanId: place.ratePlanId,
  arrivalDate,
  departureDate,
  adults: 2,
  children: 0,
});
const hold = (place: Place, from: string, to: string) =>
  run((tx) =>
    createHold(deps, tx, ORG, {
      ...stay(place, from, to),
      childAges: [],
      extras: [],
      promoCode: null,
      locale: "en",
    }),
  );
const byHand = (place: Place, from: string, to: string) => ({
  ...stay(place, from, to),
  pets: 0,
  waived: [],
  totalMinor: null,
});
const bookByHand = (place: Place, from: string, to: string) =>
  run((tx) =>
    bookStaffStay(deps, tx, ORG, {
      ...byHand(place, from, to),
      guest: { name: "Rita", surname: "Matos" },
      payment: "later",
      allowBroken: true,
      askGuest: false,
      confirm: false,
      source: "phone",
      createdBy: ORG,
    }),
  );
const search = (place: Place, arrivalDate: string, departureDate: string) =>
  run((tx) =>
    searchProperty(deps, tx, ORG, place.id, {
      arrivalDate,
      departureDate,
      adults: 2,
      children: 0,
    }),
  );

const place = async (title: string, rooms: number): Promise<Place> => {
  const made = await run((tx) =>
    createProperty(
      {
        repo: new DrizzlePropertyRepository(tx, ORG),
        clock,
        orgId: ORG,
        horizonDays: 90,
        webhookCredentials: async () => ({ token: `tok-${title}`, secretSealed: "s:x" }),
      },
      rooms === 1
        ? { title, kind: "single_unit", currency: "EUR", timezone: "Europe/Lisbon" }
        : {
            title,
            kind: "multi_unit",
            currency: "EUR",
            timezone: "Europe/Lisbon",
            roomTypes: [{ title: "Double", countOfRooms: rooms, occAdults: 2, occChildren: 0 }],
          },
    ),
  );
  if (!made.ok) throw made.error;
  await run((tx) => enableDirectChannel(deps, tx, ORG, made.value.property.id, true));
  return {
    id: made.value.property.id,
    roomTypeId: made.value.roomTypes[0]!.id,
    ratePlanId: made.value.ratePlans[0]!.id,
  };
};

beforeAll(async () => {
  handle = await createTestDb();
  deps = {
    db: handle.db,
    clock,
    crypto,
    log,
    mailer: { send: async () => undefined },
    payments: new FakePaymentProvider(),
  };
  await withoutTenant(handle.db, (tx) =>
    tx
      .insert(schema.organization)
      .values({ id: ORG, name: "O", slug: "o-rules", country: "PT", defaultCurrency: "EUR" }),
  );
  flat = await place("Alfama", 1);
  hotel = await place("Largo", 3);
  await run((tx) => tx.update(schema.property).set({ state: "live" }));
});
afterAll(() => handle.close());
beforeEach(async () => {
  clock.set(START);
  await run((tx) => tx.execute(sql`update booking_hold set state = 'expired'`));
  await rules(flat, {});
  await rules(hotel, {});
});

describe("nights kept free between two stays", () => {
  it("closes the nights around a stay for guests, everywhere, and not for the host", async () => {
    await rules(flat, { gapNights: 1 });
    await hold(flat, "2026-06-10", "2026-06-12");
    expect(await offer(flat, "2026-06-08", "2026-06-13")).toEqual([
      ["06-08", 1, 1, 1, null],
      ["06-09", 1, 0, 0, "preparation"],
      ["06-10", 0, 0, 0, null],
      ["06-11", 0, 0, 0, null],
      ["06-12", 1, 0, 0, "preparation"],
      ["06-13", 1, 1, 1, null],
    ]);
    // the website says so, and names the next days that do work
    const { offers, others } = await search(flat, "2026-06-12", "2026-06-14");
    expect(offers).toEqual([]);
    expect(others.map((o) => [o.how, o.arrivalDate])).toContainEqual(["later", "2026-06-13"]);
    await expect(hold(flat, "2026-06-12", "2026-06-14")).rejects.toThrow(/no longer available/);

    // the host sees the reason and may book it all the same
    const price = await run((tx) =>
      priceStaffStay(deps, tx, ORG, byHand(flat, "2026-06-12", "2026-06-14")),
    );
    expect([price.blocked, price.broken]).toEqual([[], ["kept for preparation on 2026-06-12"]]);

    // the guest at the checkout walks away: the nights around the stay come back with it
    clock.advance({ minutes: 16 });
    await expireHolds(deps);
    expect(await offer(flat, "2026-06-08", "2026-06-13")).toEqual(
      ["08", "09", "10", "11", "12", "13"].map((d) => [`06-${d}`, 1, 1, 1, null]),
    );
  });

  it("in a house with several rooms, only when no room could be free in time", async () => {
    await rules(hotel, { gapNights: 1 });
    for (const [from, to] of [
      ["2026-06-20", "2026-06-22"],
      ["2026-06-20", "2026-06-23"],
      ["2026-06-22", "2026-06-24"],
    ] as const)
      await hold(hotel, from, to);
    expect(await offer(hotel, "2026-06-18", "2026-06-25")).toEqual([
      ["06-18", 3, 3, 3, null],
      ["06-19", 3, 1, 1, "preparation"],
      ["06-20", 1, 1, 1, null],
      ["06-21", 1, 0, 0, "preparation"],
      ["06-22", 1, 0, 0, "preparation"],
      ["06-23", 2, 1, 1, "preparation"],
      ["06-24", 3, 2, 2, "preparation"],
      ["06-25", 3, 3, 3, null],
    ]);
  });
});

describe("how late and how far ahead", () => {
  it("follows the clock of the place, and writes only the nights that move", async () => {
    clock.set("2026-06-01T16:59:00Z"); // 17:59 in Lisbon
    await rules(flat, { noticeDays: 1, noticeUntil: 18, windowMonths: 1 });
    expect(await offer(flat, "2026-06-01", "2026-06-03")).toEqual([
      ["06-01", 1, 0, 0, "notice"],
      ["06-02", 1, 1, 1, null],
      ["06-03", 1, 1, 1, null],
    ]);
    expect(await offer(flat, "2026-06-30", "2026-07-03")).toEqual([
      ["06-30", 1, 1, 1, null],
      ["07-01", 1, 1, 1, null],
      ["07-02", 1, 0, 0, "window"],
      ["07-03", 1, 0, 0, "window"],
    ]);
    const before = await nights(flat, "2026-06-01", "2026-08-29");
    expect(before).toHaveLength(90);
    expect(await moveBookingRules(deps)).toEqual({ places: 0 });

    clock.set("2026-06-01T17:00:00Z"); // six in the evening: tomorrow is too late now
    expect(await moveBookingRules(deps)).toEqual({ places: 1 });
    clock.set("2026-06-01T23:05:00Z"); // five past midnight in Lisbon, still the 1st in UTC
    expect(await moveBookingRules(deps)).toEqual({ places: 1 });
    const after = await nights(flat, "2026-06-01", "2026-08-29");
    expect(
      after.filter((n, i) => n.version !== before[i]!.version).map((n) => [n.date, n.direct]),
    ).toEqual([
      ["06-02", 0],
      ["07-02", 1],
    ]);
    expect(await moveBookingRules(deps)).toEqual({ places: 0 });
    await expect(hold(flat, "2026-06-02", "2026-06-05")).rejects.toThrow(/no longer available/);
    const price = await run((tx) =>
      priceStaffStay(deps, tx, ORG, byHand(flat, "2026-07-01", "2026-07-04")),
    );
    expect(price.broken).toEqual(["too far ahead on 2026-07-03"]);
  });

  it("new nights at the end of the calendar are never on sale for a moment", async () => {
    await rules(flat, { windowMonths: 1 });
    expect((await nights(flat, "2026-08-29", "2026-12-31")).map((n) => n.date)).toEqual(["08-29"]);
    await extendHorizons({ db: handle.db, clock, log, horizonDays: 95 });
    expect(await offer(flat, "2026-08-29", "2026-12-31")).toEqual(
      ["08-29", "08-30", "08-31", "09-01", "09-02", "09-03"].map((d) => [d, 1, 0, 0, "window"]),
    );
    expect(await offer(hotel, "2026-09-03", "2026-09-03")).toEqual([["09-03", 3, 3, 3, null]]);
  });
});

describe("rooms kept for the host's own guests", () => {
  it("the website sells them, the channels only shortly before", async () => {
    await rules(hotel, { keepRooms: 1, releaseDays: 3 });
    expect(await offer(hotel, "2026-06-03", "2026-06-06")).toEqual([
      ["06-03", 3, 3, 3, null],
      ["06-04", 3, 3, 3, null],
      ["06-05", 3, 3, 2, null],
      ["06-06", 3, 3, 2, null],
    ]);
    clock.set("2026-06-02T09:00:00Z");
    await moveBookingRules(deps);
    expect((await offer(hotel, "2026-06-05", "2026-06-06")).map((n) => n[3])).toEqual([3, 2]);
    // two rooms gone: the last one is for the host's own site only
    await hold(hotel, "2026-06-06", "2026-06-07");
    await hold(hotel, "2026-06-06", "2026-06-07");
    expect(await offer(hotel, "2026-06-06", "2026-06-06")).toEqual([["06-06", 1, 1, 0, null]]);
    expect((await search(hotel, "2026-06-06", "2026-06-07")).offers).toHaveLength(1);
  });

  it("never the only room of a place", async () => {
    await rules(flat, { keepRooms: 2 });
    expect(await offer(flat, "2026-06-06", "2026-06-06")).toEqual([["06-06", 1, 1, 1, null]]);
  });
});

describe("what a change does, said before it is saved", () => {
  it("is what the calendar shows afterwards", async () => {
    await hold(flat, "2026-06-10", "2026-06-12");
    await run((tx) =>
      tx.execute(
        sql`update rate_day set values = values || '{"rate": 15000}' where rate_plan_id = ${flat.ratePlanId} and date = '2026-06-12'`,
      ),
    );
    const next = { ...NO_BOOKING_RULES, noticeDays: 2, windowMonths: 2, gapNights: 1 };
    const effect = await run((tx) => rulesEffect(tx, ORG, flat.id, next, nowMs()));
    const was = await nights(flat, "2026-06-01", "2026-12-31");
    await rules(flat, next);
    const is = await nights(flat, "2026-06-01", "2026-12-31");
    const closed = (why: string) =>
      is.filter((n, i) => n.why === why && n.direct < was[i]!.direct).length;
    expect({ ...effect, soon: [] }).toEqual({
      first: "2026-06-03",
      last: "2026-08-01",
      closes: {
        notice: closed("notice"),
        window: closed("window"),
        preparation: closed("preparation"),
      },
      preparationMinor: 10_000 + 15_000,
      opens: 0,
      direct: 0,
      soon: [],
    });
    // the picture beside the figures: six weeks from today, each night as it will be
    expect(effect!.soon.map((n) => n.date)).toHaveLength(42);
    expect(
      effect!.soon.map((n, i) => [n.date.slice(5), n.free, n.open, n.channels, n.why, i]),
    ).toEqual(is.slice(0, 42).map((n, i) => [n.date, n.available, n.direct, n.channels, n.why, i]));
    expect(effect!.soon.filter((n) => n.moved).map((n) => n.date)).toEqual([
      "2026-06-01",
      "2026-06-02",
      "2026-06-09",
      "2026-06-12",
    ]);
    expect(effect!.closes).toMatchObject({ notice: 2, preparation: 2 });
    // and back again
    const back = await run((tx) => rulesEffect(tx, ORG, flat.id, NO_BOOKING_RULES, nowMs()));
    expect(back).toMatchObject({
      closes: { notice: 0, window: 0, preparation: 0 },
      opens: closed("notice") + closed("window") + closed("preparation"),
    });
  });
});

describe("one save for many places", () => {
  const save = (changes: Array<[Place, Partial<BookingRules>]>) =>
    run((tx) =>
      saveBookingRules(
        tx,
        ORG,
        changes.map(([p, r]) => ({ propertyId: p.id, rules: { ...NO_BOOKING_RULES, ...r } })),
        nowMs(),
        ORG,
      ),
    );
  const saved = () =>
    run((tx) => new DrizzleBookingRulesRepository(tx, ORG).places()).then((all) =>
      all.map((p) => [p.title, p.rules.gapNights, p.rules.noticeDays, p.rooms, p.horizonEnd]),
    );

  it("is in force at once, and what each place had puts it back", async () => {
    await rules(hotel, { noticeDays: 1 });
    const before = await save([
      [hotel, { gapNights: 1 }],
      [flat, { gapNights: 2 }],
    ]);
    expect((await saved()).slice(0, 2)).toEqual([
      ["Alfama", 2, 0, 1, "2026-09-03"],
      ["Largo", 1, 0, 3, "2026-09-03"],
    ]);
    expect((await offer(hotel, "2026-06-01", "2026-06-01"))[0]!.slice(1, 4)).toEqual([3, 3, 3]);
    await save([]); // nothing asked, nothing done
    await run((tx) => saveBookingRules(tx, ORG, before, nowMs(), ORG));
    expect((await saved()).slice(0, 2).map((p) => p.slice(0, 3))).toEqual([
      ["Alfama", 0, 0],
      ["Largo", 0, 1],
    ]);
    expect(await offer(hotel, "2026-06-01", "2026-06-02")).toEqual([
      ["06-01", 3, 0, 0, "notice"],
      ["06-02", 3, 3, 3, null],
    ]);
  });

  it("a long list is finished by the worker, not while the host waits", async () => {
    const many: Place[] = [];
    for (let i = 0; i < 12; i++) many.push(await place(`Casa ${String(i + 10)}`, 1));
    const all = [flat, hotel, ...many];
    const before = await save(all.map((p) => [p, { noticeDays: 2 }]));
    expect(before).toHaveLength(14);
    const late = async () =>
      (await Promise.all(all.map((p) => offer(p, "2026-06-01", "2026-06-01")))).filter(
        ([n]) => n![4] !== "notice",
      ).length;
    expect(await late()).toBe(2);
    const events = await run((tx) =>
      rawRows<{ type: string }>(
        tx,
        sql`select type from outbox_event where type = 'booking_rules.saved' and published_at is null`,
      ),
    );
    expect(events).toHaveLength(1);
    // what the event starts, and the clock's own round five minutes later would do as well
    expect(await moveBookingRules(deps)).toEqual({ places: 2 });
    expect(await late()).toBe(0);
    await run((tx) =>
      tx.execute(sql`update property set archived_at = now() where title like 'Casa %'`),
    );
  });
});

describe("a guest who is already there asks for one more night", () => {
  it("hears no when the night is needed to prepare for the next one", async () => {
    await rules(flat, { gapNights: 1, noticeDays: 7 });
    const mine = await bookByHand(flat, "2026-07-06", "2026-07-08");
    if (!mine.ok) throw new Error("not booked");
    const ask = async (night: string) => {
      const [room] = await run((tx) =>
        rawRows<{ id: string }>(
          tx,
          sql`select br.id from booking_room br where br.booking_id = ${mine.bookingId}`,
        ),
      );
      const [n] = await run((tx) =>
        freeForGuest(
          tx,
          ORG,
          {
            propertyId: flat.id,
            roomTypeId: flat.roomTypeId,
            from: night,
            to: night,
            nowMs: nowMs(),
          },
          new Set([room!.id]),
        ),
      );
      return [n!.available, n!.kept, n!.why];
    };
    // strangers cannot have the 8th: the room is being prepared. The guest who sleeps there can
    expect((await offer(flat, "2026-07-08", "2026-07-08"))[0]!.slice(1)).toEqual([
      1,
      0,
      0,
      "preparation",
    ]);
    expect(await ask("2026-07-08")).toEqual([1, 0, null]);
    expect((await bookByHand(flat, "2026-07-10", "2026-07-12")).ok).toBe(true);
    expect(await ask("2026-07-08")).toEqual([1, 0, null]);
    expect(await ask("2026-07-09")).toEqual([1, 1, "preparation"]);
  });
});

describe("the booking site", () => {
  it("knows the first and the last day before anything is asked", async () => {
    await rules(flat, { noticeDays: 1, noticeUntil: 9, windowMonths: 2 });
    // ten in the morning in Lisbon: the hour is over
    expect((await run((tx) => bookingDays(deps, tx, ORG, flat.id))).open).toEqual({
      today: "2026-06-01",
      first: "2026-06-03",
      last: "2026-08-01",
      keepFrom: null,
    });
  });
});

describe("one count of free rooms", () => {
  it("two guests who press Book at the same moment do not both get the last room", async () => {
    const both = await Promise.allSettled([
      hold(flat, "2026-06-15", "2026-06-17"),
      hold(flat, "2026-06-16", "2026-06-18"),
    ]);
    // PGlite has one connection and does this by itself; a real server needs the lock
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("a guest at the checkout and the host on the phone do not sell the same night", async () => {
    const [guest, host] = await Promise.allSettled([
      hold(flat, "2026-06-15", "2026-06-17"),
      bookByHand(flat, "2026-06-15", "2026-06-17"),
    ]);
    const sold = [
      guest.status === "fulfilled",
      host.status === "fulfilled" && host.value.ok === true,
    ];
    expect(sold.filter(Boolean)).toHaveLength(1);
    expect(await offer(flat, "2026-06-15", "2026-06-16")).toEqual([
      ["06-15", 0, 0, 0, null],
      ["06-16", 0, 0, 0, null],
    ]);
  });

  it("one room more on an overbooked night is not a room to sell", async () => {
    const rooms = (n: number) =>
      run(async (tx) => {
        await tx.execute(
          sql`update room_type set count_of_rooms = ${n} where id = ${hotel.roomTypeId}`,
        );
        await recountNights(tx, ORG, hotel.id, nowMs(), "count_change");
        return n;
      });
    await rooms(4);
    for (let i = 0; i < 4; i++)
      expect((await bookByHand(hotel, "2026-07-20", "2026-07-21")).ok).toBe(true);
    // a room is given up: four stays for three rooms
    await rooms(3);
    expect((await offer(hotel, "2026-07-20", "2026-07-21")).map((n) => n[1])).toEqual([0, 3]);
    // and here it is again: everybody has a bed, and still nothing is free
    await rooms(4);
    expect((await offer(hotel, "2026-07-20", "2026-07-21")).map((n) => n[1])).toEqual([0, 4]);
    await rooms(3);
  });
});

describe("the list of places", () => {
  it("offers the nearest nights the rules allow", async () => {
    await rules(flat, { noticeDays: 3 });
    await rules(hotel, { noticeDays: 5 });
    const cards = await run((tx) =>
      searchPortfolio(deps, tx, ORG, {
        arrivalDate: "2026-06-02",
        departureDate: "2026-06-04",
        adults: 2,
        children: 0,
      }),
    );
    expect(cards.map((c) => [c.property.title, c.instead?.arrivalDate])).toEqual([
      ["Alfama", "2026-06-04"],
      ["Largo", "2026-06-06"],
    ]);
  });
});
