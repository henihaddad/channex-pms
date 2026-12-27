import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import {
  diffProjection,
  Id,
  nightsOnOffer,
  NO_BOOKING_RULES,
  openNights,
  ProjectionConflict,
  projectRevision,
  type BookingRevisionPayload,
  type Crypto,
} from "@pms/core";
import { createTestDb } from "../testing/index.js";
import type { DbHandle } from "../client.js";
import { rawRows, withoutTenant, withTenant, type Tx } from "../tenant.js";
import * as s from "../schema/index.js";
import { sql } from "drizzle-orm";
import { roomUse } from "./booking-rules.js";
import { DrizzleBookingRepository } from "./bookings.js";
import { lastNightOf, loadFamily, lockInventory } from "./inventory.js";
import { DrizzleReservationRepository } from "./reservations.js";

/**
 * What takes a room off sale is counted in one query, for everything that shares rooms (spec 06
 * §6.2a), and a change from the channel leaves what people decided about a stay alone (BK-9).
 */
let handle: DbHandle;
const ORG = Id.next();
const OTHER = Id.next();
const actor = { type: "user" as const, id: Id.next() };
const NOW = "2026-09-01T12:00:00Z";
const crypto: Crypto = {
  randomToken: () => randomBytes(8).toString("hex"),
  sha256Hex: (x) => createHash("sha256").update(x).digest("hex"),
  seal: async (p) => `s:${p}`,
  open: async (p) => p.slice(2),
};
const run = <T>(fn: (tx: Tx) => Promise<T>, orgId: string = ORG) =>
  withTenant(handle.db, { orgId, actor }, fn);

interface Place {
  property: string;
  type: string;
  plan: string;
  units: string[];
}
async function place(title: string, count = 1, property = Id.next() as string): Promise<Place> {
  const p: Place = {
    property,
    type: Id.next(),
    plan: Id.next(),
    units: Array.from({ length: count }, () => Id.next()),
  };
  await run(async (tx) => {
    await tx
      .insert(s.property)
      .values({
        id: property,
        orgId: ORG,
        kind: count > 1 ? "hotel" : "single_unit",
        title,
        currency: "EUR",
        timezone: "Europe/Lisbon",
        state: "live",
      })
      .onConflictDoNothing();
    await tx
      .insert(s.roomType)
      .values({ id: p.type, orgId: ORG, propertyId: property, title, countOfRooms: count });
    await tx.insert(s.ratePlan).values({
      id: p.plan,
      orgId: ORG,
      propertyId: property,
      roomTypeId: p.type,
      title: "Standard",
      currency: "EUR",
    });
    await tx.insert(s.unit).values(
      p.units.map((id, i) => ({
        id,
        orgId: ORG,
        propertyId: property,
        roomTypeId: p.type,
        name: `${title} ${String(i + 1)}`,
      })),
    );
  });
  return p;
}
const link = (whole: Place, part: Place, units = 1) =>
  run((tx) =>
    tx.insert(s.roomTypePart).values({ orgId: ORG, wholeId: whole.type, partId: part.type, units }),
  );
const days = (from: string, n: number) =>
  Object.fromEntries(
    Array.from({ length: n }, (_, i) => [
      new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10),
      10_000,
    ]),
  );
const after = (from: string, n: number) =>
  new Date(Date.parse(from) + n * 86_400_000).toISOString().slice(0, 10);

let seq = 0;
interface StayInput {
  code: string;
  from: string;
  nights: number;
  places?: Array<Place | null>;
  status?: "new" | "modified" | "cancelled";
  over?: Partial<BookingRevisionPayload>;
}
function revision({ code, from, nights, places = [flat], status = "new", over = {} }: StayInput) {
  seq += 1;
  const to = after(from, nights);
  return {
    revisionId: Id.next(),
    bookingId: code,
    systemId: String(1000 + seq),
    propertyId: places.find((p) => p !== null)?.property ?? flat.property,
    status,
    arrivalDate: from,
    departureDate: to,
    currency: "EUR",
    amount: 10_000 * nights * places.length,
    otaName: "BookingCom",
    otaReservationCode: code,
    insertedAt: `2026-09-01T10:00:${String(seq).padStart(2, "0")}Z`,
    rooms: places.map((p) => ({
      roomTypeId: p?.type ?? null,
      ratePlanId: p?.plan ?? null,
      checkinDate: from,
      checkoutDate: to,
      days: days(from, nights),
      occupancy: { adults: 2, children: 0, infants: 0 },
      guests: [{ name: "Ana", surname: "Silva" }],
    })),
    customer: { name: "Ana", surname: "Silva" },
    services: [],
    taxes: [],
    raw: {},
    ...over,
  } satisfies BookingRevisionPayload;
}
async function apply(rev: BookingRevisionPayload): Promise<string> {
  return run(async (tx) => {
    const repo = new DrizzleBookingRepository(tx, ORG, crypto);
    const prev = await repo.loadProjection(rev.bookingId);
    const next = projectRevision(rev, prev?.bookingId ?? Id.next(), prev);
    await repo.applyRevision({
      revision: rev,
      projection: next,
      diff: diffProjection(prev, next),
      events: [],
      now: NOW,
    });
    return next.bookingId;
  });
}
const rooms = (bookingId: string) =>
  run((tx) =>
    rawRows<{ id: string; type: string | null; unit: string | null; state: string | null }>(
      tx,
      sql`select br.id, br.room_type_id as type, br.assigned_unit_id as unit, ss.state
        from booking_room br left join stay_state ss on ss.booking_room_id = br.id
        where br.booking_id = ${bookingId} order by br.id`,
    ),
  );

let villa: Place;
let upstairs: Place;
let garden: Place;
let flat: Place;
let double: Place;
let single: Place;

beforeAll(async () => {
  handle = await createTestDb();
  for (const [id, slug] of [
    [ORG, "org-inv"],
    [OTHER, "org-inv-other"],
  ] as const)
    await withoutTenant(handle.db, (tx) =>
      tx
        .insert(s.organization)
        .values({ id, name: "Org", slug, country: "PT", defaultCurrency: "EUR" }),
    );
  await withoutTenant(handle.db, (tx) =>
    tx.insert(s.user).values({
      id: actor.id,
      email: "ops@example.com",
      name: "Ops",
      passwordHash: "x",
      locale: "en",
    }),
  );
  villa = await place("Whole villa");
  upstairs = await place("Upstairs");
  garden = await place("Garden flat");
  flat = await place("Flat");
  double = await place("Double", 3);
  single = await place("Single", 1, double.property);
  await link(villa, upstairs);
  await link(villa, garden);
});
afterAll(async () => handle.close());

describe("what shares rooms", () => {
  it("is the same family whoever asks, and a listing alone is its own", async () => {
    const ids = [villa, upstairs, garden].map((p) => p.type).sort();
    for (const p of [villa, upstairs, garden]) {
      const f = await run((tx) => loadFamily(tx, p.type));
      expect(f.members.map((m) => m.id).sort()).toEqual(ids);
      expect(f.parts).toHaveLength(2);
      expect(f.parts).toContainEqual({ wholeId: villa.type, partId: garden.type, units: 1 });
    }
    const alone = await run((tx) => loadFamily(tx, flat.type));
    expect(alone).toMatchObject({
      members: [{ id: flat.type, title: "Flat", propertyId: flat.property, count: 1 }],
      parts: [],
    });
    expect(alone.members[0]!.archived).toBe(false);
  });

  it("is refused when it makes no sense, and is nobody else's business", async () => {
    await expect(link(villa, villa)).rejects.toThrow();
    await expect(link(villa, flat, 0)).rejects.toThrow();
    await expect(link(villa, garden)).rejects.toThrow();
    expect(await run((tx) => tx.select().from(s.roomTypePart), OTHER)).toEqual([]);
    expect((await run((tx) => loadFamily(tx, villa.type), OTHER)).members).toEqual([]);
  });

  it("knows the last night on the calendar", async () => {
    expect(await run((tx) => lastNightOf(tx, [villa.type]))).toBeNull();
    await run((tx) =>
      tx.insert(s.availabilityDay).values(
        ["2027-01-01", "2027-02-01"].map((date) => ({
          orgId: ORG,
          propertyId: garden.property,
          roomTypeId: garden.type,
          date,
          available: 1,
        })),
      ),
    );
    expect(await run((tx) => lastNightOf(tx, [villa.type, garden.type]))).toBe("2027-02-01");
    expect(await run((tx) => lastNightOf(tx, []))).toBeNull();
  });
});

describe("what is booked, held or closed (INV-2)", () => {
  const open = openNights(NO_BOOKING_RULES, { today: "2026-09-01", hour: 12 });
  const use = (p: Place, from: string, to: string) =>
    run(async (tx) => {
      const { members } = await loadFamily(tx, p.type);
      const used = await roomUse(tx, {
        roomTypeIds: members.map((m) => m.id),
        from,
        to,
        nowIso: NOW,
      });
      return Object.fromEntries(
        members
          .flatMap((m) =>
            nightsOnOffer(used.get(m.id)!, NO_BOOKING_RULES, open, from, to).map(
              (n): [string, number] => [
                `${m.title} ${n.date.slice(5)}`,
                m.count - n.available + n.overbookedBy,
              ],
            ),
          )
          .filter(([, n]) => n > 0)
          .sort(([a], [b]) => a.localeCompare(b)),
      );
    });

  it("counts the whole family in one go, inside the dates asked for", async () => {
    await apply(revision({ code: "v1", from: "2026-10-01", nights: 3, places: [villa] }));
    await apply(revision({ code: "u1", from: "2026-10-03", nights: 2, places: [upstairs] }));
    await apply(revision({ code: "f1", from: "2026-10-01", nights: 9, places: [flat] }));
    expect(await use(garden, "2026-10-02", "2026-10-09")).toEqual({
      "Upstairs 10-03": 1,
      "Upstairs 10-04": 1,
      "Whole villa 10-02": 1,
      "Whole villa 10-03": 1,
    });
    await apply(
      revision({
        code: "u1",
        from: "2026-10-03",
        nights: 2,
        places: [upstairs],
        status: "cancelled",
      }),
    );
    expect(await use(villa, "2026-10-03", "2026-10-04")).toEqual({ "Whole villa 10-03": 1 });
  });

  it("counts two rooms as two, a unit closed twice as one, and only holds that still live", async () => {
    await apply(
      revision({
        code: "h1",
        from: "2026-11-01",
        nights: 2,
        places: [double, double, single],
      }),
    );
    const block = (from: string, to: string, unitId: string | null, reduces = true) =>
      run((tx) =>
        tx.insert(s.unitBlock).values({
          id: Id.next(),
          orgId: ORG,
          propertyId: double.property,
          roomTypeId: double.type,
          unitId,
          dateFrom: from,
          dateTo: to,
          reason: "maintenance",
          reducesAvailability: reduces,
        }),
      );
    await block("2026-11-02", "2026-11-04", double.units[0]!);
    await block("2026-11-03", "2026-11-05", double.units[0]!);
    await block("2026-11-03", "2026-11-04", null);
    await block("2026-11-01", "2026-11-09", double.units[1]!, false);
    const hold = (arrivalDate: string, departureDate: string, expiresAt: string) =>
      run((tx) =>
        tx.insert(s.bookingHold).values({
          id: Id.next(),
          orgId: ORG,
          propertyId: double.property,
          roomTypeId: double.type,
          ratePlanId: double.plan,
          arrivalDate,
          departureDate,
          adults: 2,
          quote: {},
          expiresAt,
        }),
      );
    await hold("2026-11-04", "2026-11-06", "2026-09-01T12:10:00Z");
    await hold("2026-11-04", "2026-11-06", "2026-09-01T12:00:00Z");
    expect(await use(double, "2026-11-01", "2026-11-06")).toEqual({
      "Double 11-01": 2,
      "Double 11-02": 3,
      "Double 11-03": 2,
      "Double 11-04": 2,
      "Double 11-05": 1,
    });
    await run((tx) =>
      tx.execute(sql`update unit set status = 'out_of_order' where id = ${double.units[0]!}`),
    );
    // the unit out of order is the one the blocks were on
    expect(await use(double, "2026-11-03", "2026-11-06")).toEqual({
      "Double 11-03": 2,
      "Double 11-04": 2,
      "Double 11-05": 2,
      "Double 11-06": 1,
    });
  });
});

describe("a change from the channel (BK-9)", () => {
  it("keeps the unit and the check-in of a stay, and lets go of a unit somebody else has before it arrives", async () => {
    const id = await apply(
      revision({ code: "m1", from: "2026-12-01", nights: 2, places: [double] }),
    );
    const [room] = await rooms(id);
    await run(async (tx) => {
      await tx.execute(
        sql`update booking_room set assigned_unit_id = ${double.units[2]!} where id = ${room!.id}`,
      );
      await new DrizzleReservationRepository(tx, ORG, crypto).setStayState(
        room!.id,
        "checked_in",
        actor.id,
      );
    });
    await apply(
      revision({ code: "m1", from: "2026-12-01", nights: 3, places: [double], status: "modified" }),
    );
    expect(await rooms(id)).toEqual([
      { id: room!.id, type: double.type, unit: double.units[2], state: "checked_in" },
    ]);
    // the next guest of that unit arrives on the 5th
    const next = await apply(
      revision({ code: "m2", from: "2026-12-05", nights: 2, places: [double] }),
    );
    await run((tx) =>
      tx.execute(
        sql`update booking_room set assigned_unit_id = ${double.units[2]!} where booking_id = ${next}`,
      ),
    );
    await apply(
      revision({ code: "m1", from: "2026-12-01", nights: 5, places: [double], status: "modified" }),
    );
    // who is in the house stays put: the next guest is the one to move
    expect(await rooms(id)).toMatchObject([{ unit: double.units[2], state: "checked_in" }]);
    expect(await rooms(next)).toMatchObject([{ unit: double.units[2] }]);
    // who has not arrived yet waits for another room
    await run((tx) =>
      tx.execute(sql`update stay_state set state = 'expected' where booking_room_id = ${room!.id}`),
    );
    await apply(
      revision({ code: "m1", from: "2026-12-01", nights: 6, places: [double], status: "modified" }),
    );
    expect(await rooms(id)).toMatchObject([{ id: room!.id, unit: null }]);
    expect(await rooms(next)).toMatchObject([{ unit: double.units[2] }]);
    // another kind of room is another unit
    await run((tx) =>
      tx.execute(
        sql`update booking_room set assigned_unit_id = ${double.units[1]!} where id = ${room!.id}`,
      ),
    );
    await apply(
      revision({ code: "m1", from: "2026-12-01", nights: 2, places: [single], status: "modified" }),
    );
    expect(await rooms(id)).toMatchObject([{ id: room!.id, type: single.type, unit: null }]);
  });

  it("keeps a mapping made by hand, and says who made it", async () => {
    const stay = { code: "x1", from: "2026-12-10", nights: 1, places: [null] };
    const id = await apply(revision(stay));
    await run((tx) =>
      new DrizzleReservationRepository(tx, ORG, crypto).resolveMapping(
        id,
        flat.type,
        flat.plan,
        actor.id,
      ),
    );
    await apply(revision({ ...stay, nights: 2, status: "modified" }));
    expect(await rooms(id)).toMatchObject([{ type: flat.type }]);
    const [r] = await run((tx) =>
      rawRows<{ placement: unknown; mapping: string; plan: string; nights: number }>(
        tx,
        sql`select br.placement, b.mapping_state as mapping, br.rate_plan_id as plan,
            (select count(*)::int from booking_room_day d where d.booking_room_id = br.id and d.room_type_id = br.room_type_id) as nights
          from booking_room br join booking b on b.id = br.booking_id where b.id = ${id}`,
      ),
    );
    expect(r).toMatchObject({
      mapping: "mapped",
      plan: flat.plan,
      nights: 2,
      placement: { channelRoomTypeId: null, channelPropertyId: flat.property, by: actor.id },
    });
    // the channel learns the room at last: nothing special about the stay any more
    await apply(revision({ ...stay, places: [flat], status: "modified" }));
    const [after] = await run((tx) =>
      rawRows<{ placement: unknown }>(
        tx,
        sql`select placement from booking_room where booking_id = ${id}`,
      ),
    );
    expect(after!.placement).toBeNull();
  });

  it("is refused when it was worked out from a booking that has changed since", async () => {
    const stay = { code: "c1", from: "2027-01-10", nights: 1 };
    const project = async (rev: BookingRevisionPayload) => {
      const prev = await run((tx) =>
        new DrizzleBookingRepository(tx, ORG, crypto).loadProjection(rev.bookingId),
      );
      return { rev, next: projectRevision(rev, prev?.bookingId ?? Id.next(), prev) };
    };
    const write = ({ rev, next }: Awaited<ReturnType<typeof project>>) =>
      run((tx) =>
        new DrizzleBookingRepository(tx, ORG, crypto).applyRevision({
          revision: rev,
          projection: next,
          diff: null,
          events: [],
          now: NOW,
        }),
      );
    // two readers saw no booking: one of them creates it
    const [one, two] = [await project(revision(stay)), await project(revision(stay))];
    await write(one);
    await expect(write(two)).rejects.toThrow(ProjectionConflict);
    // two readers saw the same booking: the second one has to look again
    const [three, four] = [await project(revision(stay)), await project(revision(stay))];
    await write(three);
    await expect(write(four)).rejects.toThrow(ProjectionConflict);
    await write(await project(four.rev));
  });
});

describe("the card on file (BK-7)", () => {
  const cards = (id: string) =>
    run((tx) =>
      rawRows<Record<string, unknown>>(
        tx,
        sql`select type, card_type, masked_number, vcc_balance_minor::int, vcc_effective_from::date::text as vcc_from, vcc_effective_to::date::text as vcc_to
          from payment_instrument where booking_id = ${id} order by created_at`,
      ),
    );
  const guarantee = {
    cardType: "VI",
    maskedNumber: "411111******1111",
    expiry: "10/2028",
    cardholder: "Booking.com",
    isVirtual: true,
    virtualCard: {
      currency: "EUR",
      balanceMinor: 20_000,
      effectiveDate: "2027-02-01",
      expirationDate: "2027-03-01",
    },
  };

  it("is one row per card, and a virtual one keeps its balance and its last day", async () => {
    const stay = { code: "g1", from: "2027-02-01", nights: 1 };
    const id = await apply(revision({ ...stay, over: { guarantee } }));
    await apply(
      revision({
        ...stay,
        status: "modified",
        over: {
          guarantee: {
            ...guarantee,
            virtualCard: { ...guarantee.virtualCard, balanceMinor: 15_000 },
          },
        },
      }),
    );
    expect(await cards(id)).toEqual([
      {
        type: "virtual_card",
        card_type: "VI",
        masked_number: "411111******1111",
        vcc_balance_minor: 15_000,
        vcc_from: "2027-02-01",
        vcc_to: "2027-03-01",
      },
    ]);
    await apply(
      revision({
        ...stay,
        status: "modified",
        over: { guarantee: { ...guarantee, maskedNumber: "555555******4444" } },
      }),
    );
    expect(await cards(id)).toHaveLength(2);
  });

  it("without a number is still a card, and never a reason to lose the booking", async () => {
    const id = await apply(
      revision({
        code: "g2",
        from: "2027-02-05",
        nights: 1,
        over: {
          guarantee: {
            cardType: "MC",
            maskedNumber: "",
            expiry: "",
            cardholder: "",
            isVirtual: false,
          },
        },
      }),
    );
    expect(await cards(id)).toMatchObject([
      { type: "card", card_type: "MC", masked_number: null, vcc_balance_minor: null },
    ]);
  });
});

describe.skipIf(!(process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL))(
  "one at a time for a place (needs more than one connection)",
  () => {
    it("whoever sells a part waits for whoever is selling the whole", async () => {
      const order: string[] = [];
      let sold!: () => void;
      const gate = new Promise<void>((r) => (sold = r));
      const whole = run(async (tx) => {
        await lockInventory(tx, [villa.type]);
        order.push("villa in");
        await gate;
        order.push("villa out");
      });
      await expect.poll(() => order).toEqual(["villa in"]);
      const part = run(async (tx) => {
        await lockInventory(tx, [garden.type, flat.type]);
        order.push("garden in");
      });
      // somebody else's rooms are not affected
      await run((tx) => lockInventory(tx, [double.type]));
      order.push("double");
      sold();
      await Promise.all([whole, part]);
      expect(order).toEqual(["villa in", "double", "villa out", "garden in"]);
    });
  },
);
