import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Id, type AutomationTrigger, type DomainEvent } from "@pms/core";
import {
  DrizzleGuideRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  DrizzleReservationRepository,
  rawRows,
  sql,
} from "@pms/db";
import type { BookingSpec } from "@pms/connectivity";
import { guestPortal } from "./booking-engine.js";
import type { MoneyActor } from "./guest-money/index.js";
import { runAutomation } from "./messaging.js";
import { markNoShow, takeBackNoShow, wayBackOf } from "./no-show.js";
import { issueCredential } from "./operations.js";
import { Bench, type Listing } from "./testing/bench.js";

/**
 * Spec 08 §8.10 through the whole worker: what everybody does and does not do for a guest who never
 * came, and for one who comes after all. What it costs them is in `guest-money.int.test.ts`.
 */
let b: Bench;
let at: Listing;
const STAFF: MoneyActor = { type: "user", id: Id.next() };
const night = (n: number) => b.night(n);
const nights = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => night(from + i));

/** What the channels sell of these nights. */
const free = (from: number, to: number) =>
  nights(from, to).map((d) => b.fake.ledger.ari.availability.get(`${at.remote.room}|${d}`));
const news = async () => {
  await b.fake.flushWebhooks();
  await b.work();
};

interface Stay {
  id: string;
  ref: string;
  /** Its rooms, in the order the channel lists them. */
  rooms: string[];
}
const roomsOf = (id: string) =>
  b
    .inOrg((tx) =>
      rawRows<{ id: string }>(
        tx,
        sql`select id from booking_room where booking_id = ${id} order by id`,
      ),
    )
    .then((r) => r.map((x) => x.id));
/** A guest of Booking.com from night `from` to `to`, counted from today, as the worker takes them in. */
async function book(from: number, to: number, over: Partial<BookingSpec> = {}): Promise<Stay> {
  const { bookingId: ref } = b.fake.emitBooking({
    ...{ propertyId: at.remote.property, roomTypeId: at.remote.room, ratePlanId: at.remote.plan },
    ...{ arrivalDate: night(from), departureDate: night(to) },
    days: Object.fromEntries(nights(from, to).map((d) => [d, 10_000])),
    ...over,
  });
  await news();
  const [row] = await b.inOrg((tx) =>
    rawRows<{ id: string }>(tx, sql`select id from booking where channex_booking_id = ${ref}`),
  );
  return { id: row!.id, ref, rooms: await roomsOf(row!.id) };
}

const which = (s: Stay, room = 0) => ({ bookingId: s.id, bookingRoomId: s.rooms[room]! });
/** Somebody says that nobody came for a room, and the worker does what follows. */
async function never(s: Stay, room = 0): Promise<void> {
  const r = await b.inOrg((tx) =>
    markNoShow(b.worker, tx, b.orgId, { ...which(s, room), feeMinor: 0, by: STAFF }),
  );
  if (!r.ok) throw new Error(r.problem);
  await r.finish((fn) => b.inOrg(fn));
  await b.work();
}
/** They came after all: everything the dialog promises first is what then happens. */
async function afterAll_(s: Stay, room = 0) {
  const said = await b.inOrg((tx) => wayBackOf(b.worker, tx, b.orgId, which(s, room)));
  const [doors, unit] = [await codes(s), await unitOf(s, room)];
  const done = await b.inOrg((tx) =>
    takeBackNoShow(b.worker, tx, b.orgId, { ...which(s, room), by: STAFF }),
  );
  await b.work();
  if (!done.ok) expect(done.problem).toBe(said.problem);
  else {
    expect(done.taken).toEqual(said.taken);
    expect((await codes(s)).length - doors.length).toBe(said.newCode ? 1 : 0);
    expect(await unitOf(s, room)).toBe(said.unitTaken ? null : unit);
  }
  return done;
}

const cleaning = () =>
  b.inOrg((tx) =>
    rawRows<{ date: string; state: string }>(
      tx,
      sql`select date::text, state from turnover_task where property_id = ${at.propertyId} and state <> 'cancelled' order by date`,
    ),
  );
const codes = (s: Stay) =>
  b.inOrg((tx) => new DrizzleOperationsRepository(tx, b.orgId).activeCredentials(s.id));
const detail = async (s: Stay) =>
  (await b.inOrg((tx) => new DrizzleReservationRepository(tx, b.orgId, b.crypto).detail(s.id)))!;
const unitOf = async (s: Stay, room: number) =>
  (await detail(s)).rooms.find((r) => r.id === s.rooms[room])?.assignedUnitId ?? null;

beforeAll(async () => {
  b = await Bench.open("no-show", 94_000);
});
afterAll(() => b.close());
beforeEach(async () => {
  await b.startAgain();
  at = await b.listing(`Loft ${Id.next()}`);
});

describe("the nights of a guest who never came (spec 08 §8.10)", () => {
  it("are sold again on every channel, and closed when they come after all", async () => {
    const s = await book(0, 3);
    expect(free(0, 3)).toEqual([0, 0, 0]);
    await never(s);
    expect(free(0, 3)).toEqual([1, 1, 1]);
    // said twice, by two people who both looked for the guest
    await never(s);
    expect(free(0, 3)).toEqual([1, 1, 1]);
    expect(await afterAll_(s)).toEqual({ ok: true, taken: [] });
    expect(free(0, 3)).toEqual([0, 0, 0]);
    expect(await afterAll_(s)).toEqual({ ok: true, taken: [] });
  });

  it("can be somebody else's by then: the guest at the door is let in, and both are told about", async () => {
    const s = await book(0, 3);
    await never(s);
    await book(1, 2);
    expect(free(0, 3)).toEqual([1, 0, 1]);
    expect(await afterAll_(s)).toEqual({ ok: true, taken: [night(1)] });
    expect(free(0, 3)).toEqual([0, 0, 0]);
    await b.runOnTime("alerts.compute");
    const alerts = await b.inOrg((tx) =>
      rawRows<{ type: string }>(
        tx,
        sql`select type from alert where property_id = ${at.propertyId} and state = 'open' and type = 'double_booking'`,
      ),
    );
    expect(alerts).toHaveLength(1);
  });

  it("close again when the guest changes the stay with the channel", async () => {
    const s = await book(0, 3);
    await never(s);
    b.fake.modifyBooking(s.ref, {
      ...{ arrivalDate: night(1), departureDate: night(4) },
      days: Object.fromEntries(nights(1, 4).map((d) => [d, 9_000])),
    });
    await news();
    expect(free(0, 4)).toEqual([1, 0, 0, 0]);
    expect((await detail(s)).rooms.map((r) => r.stayState)).toEqual(["expected"]);
    expect((await cleaning()).map((t) => t.date)).toEqual([night(4)]);
  });

  it("stay free while the channel only repeats itself, and when it cancels", async () => {
    const s = await book(0, 3);
    await never(s);
    b.fake.modifyBooking(s.ref, { told: { wishes: ["Late arrival, please keep the room"] } });
    await news();
    expect(free(0, 3)).toEqual([1, 1, 1]);
    expect((await detail(s)).rooms.map((r) => r.stayState)).toEqual(["no_show"]);
    b.fake.cancelBooking(s.ref);
    await news();
    expect(free(0, 3)).toEqual([1, 1, 1]);
    expect(await afterAll_(s)).toEqual({ ok: false, problem: "cancelled" });
    // Booking.com puts it back: the guest is expected
    b.fake.modifyBooking(s.ref, {});
    await news();
    expect(free(0, 3)).toEqual([0, 0, 0]);
    expect((await detail(s)).rooms.map((r) => r.stayState)).toEqual(["expected"]);
  });

  it("of one room of two: the other guest keeps everything, also when the channel takes one off", async () => {
    at = await b.listing(`Guesthouse ${Id.next()}`, 2);
    const s = await book(0, 2, { rooms: 2 });
    const [first, second] = s.rooms;
    await b.inOrg((tx) =>
      new DrizzleReservationRepository(tx, b.orgId, b.crypto).setStayState(
        second!,
        "checked_in",
        STAFF.id,
      ),
    );
    expect(free(0, 2)).toEqual([0, 0]);
    await never(s, 0);
    expect(free(0, 2)).toEqual([1, 1]);
    // the channel does not say which of two rooms that are alike it takes off
    b.fake.modifyBooking(s.ref, { rooms: 1 });
    await news();
    expect(free(0, 2)).toEqual([1, 1]);
    expect(await roomsOf(s.id)).toEqual([second]);
    expect((await detail(s)).rooms.map((r) => [r.id, r.stayState])).toEqual([
      [second, "checked_in"],
    ]);
    expect(await afterAll_(s, 0)).toEqual({ ok: false, problem: "unknown_stay" });
    expect(first).not.toBe(second);
  });

  it("are opened by the night job for guests who were marked before the nights knew it", async () => {
    const s = await book(0, 3);
    await b.inOrg((tx) =>
      tx.execute(
        sql`insert into stay_state (org_id, booking_room_id, booking_id, state, no_show_reason) values (${b.orgId}, ${s.rooms[0]!}, ${s.id}, 'no_show', 'did not arrive')`,
      ),
    );
    await b.runOnTime("availability.recount");
    expect(free(0, 3)).toEqual([1, 1, 1]);
    // once is enough
    b.clock.advance({ hours: 24 });
    await b.runOnTime("availability.recount");
    expect((await detail(s)).rooms.map((r) => r.stayState)).toEqual(["no_show"]);
    expect(await afterAll_(s)).toEqual({ ok: true, taken: [] });
    expect(free(0, 2)).toEqual([0, 0]);
  });
});

describe("what is done for a guest who never came (spec 08 §8.10)", () => {
  it("nobody cleans after them, and somebody does when they come after all", async () => {
    const s = await book(0, 3);
    expect(await cleaning()).toEqual([{ date: night(3), state: "planned" }]);
    await never(s);
    expect(await cleaning()).toEqual([]);
    // nor the next night, when everything is planned anew
    await b.runOnTime("ops.replan");
    expect(await cleaning()).toEqual([]);
    await afterAll_(s);
    expect(await cleaning()).toEqual([{ date: night(3), state: "planned" }]);
  });

  const giveCode = async (s: Stay, unitId: string | null) => {
    await b.inOrg((tx) =>
      issueCredential(b.worker, tx, b.orgId, {
        ...{ propertyId: at.propertyId, bookingId: s.id, unitId, type: "smart_lock" },
        ...{ timezone: "Europe/Lisbon", arrivalDate: night(0), departureDate: night(2) },
        issuedBy: "test",
      }),
    );
  };
  const units = () =>
    b
      .inOrg((tx) =>
        rawRows<{ id: string }>(
          tx,
          sql`select id from unit where property_id = ${at.propertyId} order by id`,
        ),
      )
      .then((r) => r.map((u) => u.id));

  it("their door code stops, and they get a new one when they come after all", async () => {
    const s = await book(0, 2);
    const [flat] = await units();
    await giveCode(s, flat!);
    const [before] = await codes(s);
    await never(s);
    expect(await codes(s)).toEqual([]);
    await afterAll_(s);
    const again = await codes(s);
    expect(again.map((c) => c.unitId)).toEqual([flat]);
    expect(again[0]!.id).not.toBe(before!.id);
  });

  it("of two doors only theirs stops, and the unit is given up when somebody else has it by then", async () => {
    at = await b.listing(`Guesthouse ${Id.next()}`, 2);
    const s = await book(0, 2, { rooms: 2 });
    const [one, two] = await units();
    const assign = (room: string, unit: string) =>
      b.inOrg((tx) =>
        tx.execute(sql`update booking_room set assigned_unit_id = ${unit} where id = ${room}`),
      );
    await assign(s.rooms[0]!, one!);
    await assign(s.rooms[1]!, two!);
    await giveCode(s, one!);
    await giveCode(s, two!);
    await never(s, 0);
    expect((await codes(s)).map((c) => c.unitId)).toEqual([two]);
    // tonight somebody else sleeps there
    const other = await book(0, 1);
    await assign(other.rooms[0]!, one!);
    await afterAll_(s, 0);
    const placed = (await detail(s)).rooms.map((r) => [r.id, r.assignedUnitId]);
    expect(placed).toEqual([
      [s.rooms[0], null],
      [s.rooms[1], two],
    ]);
    // a room without a door has no code yet: it comes with the unit
    expect((await codes(s)).map((c) => c.unitId)).toEqual([two]);
  });

  it("nothing is written to them but that their booking is cancelled", async () => {
    const s = await book(-1, 1);
    // somebody who did come, to see that the messages go out at all
    at = await b.listing(`Flat ${Id.next()}`);
    const there = await book(-1, 1);
    const messages = (tx: Parameters<Parameters<typeof b.inOrg>[0]>[0]) =>
      new DrizzleMessagingRepository(tx, b.orgId, b.crypto);
    const rule = async (trigger: AutomationTrigger, offsetDays: number | null) => {
      const templateId = await b.inOrg((tx) =>
        messages(tx).saveTemplate({
          ...{ name: `T ${trigger}`, category: "general", locale: "en", channelScope: null },
          ...{ body: `${trigger} {{guest.first_name}}`, warnings: [], createdBy: STAFF.id },
        }),
      );
      const id = await b.inOrg((tx) =>
        messages(tx).saveRule({
          ...{ name: `R ${trigger}`, trigger, offsetDays, atLocalTime: "00:00", conditions: {} },
          ...{ templateId, quietFrom: null, quietTo: null, createdBy: STAFF.id },
        }),
      );
      await b.inOrg((tx) => messages(tx).setRuleEnabled(id, true));
    };
    await rule("checkout_day", null);
    await rule("booking_cancelled", null);
    const writtenTo = async (guest: Stay) => {
      await runAutomation({ ...b.worker }, b.orgId);
      const rows = await b.inOrg((tx) =>
        rawRows<{ rule: string }>(
          tx,
          sql`select r.name as rule from automation_run a join automation_rule r on r.id = a.rule_id
              where a.booking_id = ${guest.id} and a.state = 'sent' order by a.id`,
        ),
      );
      return rows.map((r) => r.rule);
    };
    await never(s);
    // the morning they would have left
    b.clock.advance({ hours: 24 });
    expect(await writtenTo(s)).toEqual([]);
    expect(await writtenTo(there)).toEqual(["R checkout_day"]);
    b.fake.cancelBooking(s.ref);
    await news();
    expect(await writtenTo(s)).toEqual(["R booking_cancelled"]);
  });

  it("their own page keeps to itself how to get in, until they come after all (GUIDE-3)", async () => {
    await b.inOrg(async (tx) => {
      const guides = new DrizzleGuideRepository(tx, b.orgId);
      await guides.save(
        at.propertyId,
        "en",
        { sections: [{ kind: "arrival", body: "The key safe opens with 4711." }] },
        null,
      );
      await guides.setPublished(at.propertyId, "en", true);
    });
    const stay = await book(0, 3);
    const page = async () => (await b.inOrg((tx) => guestPortal(b.worker, tx, b.orgId, stay.id)))!;
    const told = async () => {
      const p = await page();
      return { off: p.off, guide: p.guide.map((g) => g.body) };
    };
    expect(await told()).toEqual({ off: null, guide: ["The key safe opens with 4711."] });
    await never(stay);
    expect(await told()).toEqual({ off: "no_show", guide: [] });
    await afterAll_(stay);
    expect(await told()).toEqual({ off: null, guide: ["The key safe opens with 4711."] });
  });

  it("stand in the list of no-shows, and in no list of guests who come", async () => {
    const s = await book(0, 3);
    at = await b.listing(`Guesthouse ${Id.next()}`, 2);
    const two = await book(0, 3, { rooms: 2 });
    const found = async (view: string) => {
      const { rows } = await b.inOrg((tx) =>
        new DrizzleReservationRepository(tx, b.orgId, b.crypto).list({ view }, night(0)),
      );
      return [s, two].map((x) => rows.some((r) => r.id === x.id));
    };
    const coming = ["arrivals_today", "in_stay", "arriving_this_week", "no_access_code"];
    for (const view of coming) expect(await found(view)).toEqual([true, true]);
    expect(await found("no_shows")).toEqual([false, false]);
    await never(s);
    await never(two, 1);
    // of the second booking somebody still comes: it is found both ways
    for (const view of coming) expect(await found(view)).toEqual([false, true]);
    expect(await found("no_shows")).toEqual([true, true]);
    await afterAll_(s);
    for (const view of coming) expect(await found(view)).toEqual([true, true]);
    expect(await found("no_shows")).toEqual([false, true]);
  });

  it("whoever follows bookings hears of it both times", async () => {
    const s = await book(0, 2);
    const heard: DomainEvent[] = [];
    const listen = async (act: Promise<unknown>) => {
      await act;
      await b.drain(async (e) => {
        if (e.type === "booking.revision_applied") heard.push(e);
        await Promise.resolve();
      });
    };
    await listen(
      b.inOrg((tx) => markNoShow(b.worker, tx, b.orgId, { ...which(s), feeMinor: 0, by: STAFF })),
    );
    await listen(
      b.inOrg((tx) => takeBackNoShow(b.worker, tx, b.orgId, { ...which(s), by: STAFF })),
    );
    const gone = nights(0, 2).map((date) => ({ roomTypeId: at.room, date }));
    expect(heard.map((e) => e.payload)).toMatchObject([
      { bookingId: s.id, nobodyCame: s.rooms, diff: { nightsAdded: [], nightsRemoved: gone } },
      { bookingId: s.id, diff: { nightsAdded: gone, nightsRemoved: [], expectedAgain: s.rooms } },
    ]);
  });
});
