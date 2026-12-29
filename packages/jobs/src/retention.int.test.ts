import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { byText, forgetOn, Id, LocalDate, type BookingRevisionPayload } from "@pms/core";
import {
  DrizzleBookingEngineRepository,
  DrizzleBookingRepository,
  DrizzleOperationsRepository,
  DrizzlePlatformRepository,
  DrizzleReservationRepository,
  eq,
  keepGuests,
  rawRows,
  schema,
  sql,
  withoutTenant,
  type Tx,
} from "@pms/db";
import { columnsWith } from "@pms/db/testing";
import { runExports } from "./platform.js";
import { forgetWhatIsOver } from "./retention.js";
import { Bench, type Listing } from "./testing/bench.js";

/**
 * Spec 13 PRIV-1 and §13.4: who a guest is stands sealed in one place from the moment the channel
 * says it, and what is over its time is gone in the morning.
 */
let b: Bench;
let at: Listing;
const outside = <T>(fn: (tx: Tx) => Promise<T>) => withoutTenant(b.db, fn);
const reservations = (tx: Tx) => new DrizzleReservationRepository(tx, b.orgId, b.crypto);
const ago = (days: number) =>
  b.clock
    .now()
    .subtract({ hours: 24 * days })
    .toString();
const purge = () => forgetWhatIsOver({ db: b.db, clock: b.clock, crypto: b.crypto, log: b.log });
const NOTHING = {
  ...{ cards: 0, notices: 0, calendars: 0, prices: 0, photos: 0, reasons: 0 },
  ...{ webhooks: 0, events: 0, followed: 0, decisions: 0, answers: 0 },
  ...{ exports: 0, holds: 0, cardholders: 0, sealed: 0, tidied: 0, guests: 0 },
};

/** Somebody whose name no other text has in it. */
const ZEPH = {
  ...{ name: "Zephyrine", surname: "Quillfeather", country: "PT", language: "pt" },
  ...{ email: "zeph@quill.example", phone: "+351 911 222 333" },
  address: { line: "Quill Lane 7", postcode: "1100-001", city: "Lisboa" },
  company: { name: "Quill Ltd", number: "PT123456789" },
};
const WHO = ["Zephyrine", "Quillfeather", "zeph@quill", "911 222 333", "411111"].concat(
  ...["Quill Lane", "Quill Ltd", "PT123456789", "lame leg"],
);
/** Names without a way to reach anybody, and a card as the channel masks it: gone a month later. */
const KNOWN = ["booking_room.guest_names", "payment_instrument.masked_number"];

const stay = (from: number, nights = 2) => ({
  ...{ propertyId: at.remote.property, roomTypeId: at.remote.room, ratePlanId: at.remote.plan },
  ...{ arrivalDate: b.night(from), departureDate: b.night(from + nights) },
  days: Object.fromEntries(Array.from({ length: nights }, (_, i) => [b.night(from + i), 10_000])),
});
const arrive = async () => {
  await b.fake.flushWebhooks();
  await b.work();
};

beforeAll(async () => {
  b = await Bench.open("rest", 93_000);
});
afterAll(() => b.close());
beforeEach(async () => {
  await b.startAgain();
  at = await b.listing(`Loft ${Id.next()}`);
});

describe("who a guest is, from the first notice to the cancellation (PRIV-1)", () => {
  it("is readable nowhere but where a room says who sleeps in it", async () => {
    const booking = b.fake.emitBooking({
      ...stay(5),
      customer: ZEPH,
      guarantee: { cardType: "visa", maskedNumber: "411111******1111", expiry: "10/2030" },
      told: { arrivalHour: "22:00", wishes: ["Ground floor please, lame leg"] },
    });
    await arrive();
    const bookingId = booking.bookingId;
    const about = { propertyId: at.remote.property, guestName: "Zephyrine Quillfeather" };
    b.fake.emitGuestMessage({ ...about, bookingId, body: "Zephyrine here, ring 911 222 333" });
    b.fake.emitBookingRequest({
      ...{ ...about, kind: "inquiry", checkIn: b.night(20), checkOut: b.night(22) },
    });
    b.fake.emitReview({ ...about, bookingId, rating: 9, text: "Lovely" });
    await arrive();
    // notices that carry the guest themselves (docs: webhook-collection)
    const says = (event: string, payload: Record<string, unknown>) =>
      b.receive({
        ...{ event, property_id: at.remote.property, user_id: null, payload },
        timestamp: b.clock.now().toString(),
      });
    await says("message", { id: "m", message: "Zephyrine again", booking_id: bookingId });
    await says("non_acked_booking", { booking_id: bookingId, customer_name: "Zephyrine Q." });
    await says("inquiry", { booking_details: { guest_name: "Zephyrine" } });
    await says("review", { id: "r", content: "By Zephyrine", reviewer_name: "Zephyrine" });
    await b.work();
    b.fake.modifyBooking(bookingId, { departureDate: b.night(8), days: { [b.night(5)]: 30_000 } });
    await arrive();
    b.fake.cancelBooking(bookingId);
    await arrive();

    const [seen] = await b.inOrg((tx) =>
      rawRows(
        tx,
        sql`select (select count(*)::int from booking_revision) as revisions, (select count(*)::int from message) as messages,
              (select count(*)::int from booking_request) as requests, (select count(*)::int from review) as reviews,
              (select count(*)::int from inbound_webhook where state <> 'processed') as waiting`,
      ),
    );
    expect(seen).toEqual({ revisions: 3, messages: 2, requests: 1, reviews: 1, waiting: 0 });
    expect(await columnsWith(b.db, WHO)).toEqual(KNOWN);
  });

  it("rows from before are made like the ones written since, and the night after there are none", async () => {
    const said = b.fake.emitBooking({ ...stay(5), customer: { ...ZEPH, surname: "Oldfeather" } });
    await arrive();
    await asBefore(said);
    const old = ["Oldfeather"];
    expect(await columnsWith(b.db, old)).toEqual(
      ["booking_revision.normalised", "booking_revision.raw_payload", "inbound_webhook.payload"]
        .concat(
          "booking_request.details",
          "booking_room.guest_names",
          "payment_instrument.cardholder",
          "pre_checkin.preferences",
        )
        .sort(byText),
    );
    expect(await purge()).toEqual({ ...NOTHING, sealed: 5, cardholders: 1 });
    expect(await columnsWith(b.db, old)).toEqual(["booking_room.guest_names"]);
    expect(await purge()).toEqual(NOTHING);

    // and it can be continued: the guest comes from where they are kept
    const last = await b.inOrg(async (tx) => {
      const [row] = await rawRows<{ id: string }>(
        tx,
        sql`select id from booking where channex_booking_id = ${said.bookingId}`,
      );
      const last = await new DrizzleBookingRepository(tx, b.orgId, b.crypto).lastRevision(row!.id);
      return { ...last, stay: await reservations(tx).detail(row!.id) };
    });
    expect(last).toMatchObject({ count: 2, revision: { customer: { surname: "Oldfeather" } } });
    const marks = await b.inOrg((tx) =>
      rawRows(
        tx,
        sql`select dedupe_hash, email_key is not null as email, phone_key is not null as phone, name_key is not null as name
            from guest where id = (select guest_id from booking where channex_booking_id = ${said.bookingId})`,
      ),
    );
    expect(marks).toEqual([{ dedupe_hash: null, email: true, phone: true, name: true }]);
    // what they wrote on the arrival form is still there for the team
    expect(last.stay).toMatchObject({
      arrivalHour: "19:30",
      wishes: { form: ["Oldfeather comes with two dogs"] },
    });
  });
});

/**
 * What a booking left behind before the history was kept without names: a revision and a notice as
 * they came, a request, a card, an arrival form, and a guest without the marks that find them again.
 */
async function asBefore({ raw, ...normalised }: BookingRevisionPayload): Promise<void> {
  const mine = { orgId: b.orgId, propertyId: at.propertyId, id: Id.next() };
  await b.inOrg(async (tx) => {
    const [booking] = await rawRows<{ id: string }>(
      tx,
      sql`select id from booking where channex_booking_id = ${normalised.bookingId}`,
    );
    const bookingId = booking!.id;
    await tx.insert(schema.bookingRevision).values({
      ...{ id: Id.next(), orgId: b.orgId, bookingId, revisionType: "new", rawPayload: raw },
      ...{ channexRevisionId: Id.next(), systemId: Id.next(), insertedAt: normalised.insertedAt },
      normalised,
    });
    await tx.insert(schema.inboundWebhook).values({
      ...{ ...mine, event: "message", dedupeKey: Id.next(), state: "processed" },
      payload: {
        ...{ event: "message", property_id: at.remote.property },
        payload: { id: "m", message: "Oldfeather speaking" },
      },
    });
    await tx.insert(schema.bookingRequest).values({
      ...{ ...mine, kind: "inquiry", providerEventId: Id.next(), providerInsertedAt: ago(1) },
      details: { guestName: "Oldfeather" },
    });
    await tx
      .insert(schema.paymentInstrument)
      .values({ id: Id.next(), orgId: b.orgId, bookingId, cardholder: "Z OLDFEATHER" });
    await tx.insert(schema.preCheckin).values({
      ...{ orgId: b.orgId, bookingId, arrivalTime: "19:30" },
      preferences: "Oldfeather comes with two dogs",
    });
    await tx.execute(
      sql`update guest set keys_version = 0, email_key = null, phone_key = null, name_key = null, dedupe_hash = 'x'
          where id = (select guest_id from booking where id = ${bookingId})`,
    );
  });
}

describe("what is over its time (spec 13 §13.4)", () => {
  it("goes at night, and nothing goes a day early", async () => {
    const mine = { orgId: b.orgId, propertyId: at.propertyId };
    const event = (id: string, publishedAt: string | null) => ({
      ...{ id, orgId: b.orgId, type: "x", payload: {}, dedupeKey: id, publishedAt },
      aggregate: { kind: "x", id },
    });
    const told = { yes: Id.next(), no: Id.next(), plugin: Id.next() };
    const kept = { event: Id.next(), waiting: Id.next() };
    const seen = { old: Id.next(), fresh: Id.next() };
    const hook = { old: Id.next(), fresh: Id.next() };
    const decided = { old: Id.next(), fresh: Id.next() };
    const answered = { old: Id.next(), fresh: Id.next() };
    await outside(async (tx) => {
      // what the listing itself left behind, all of it from today
      await tx
        .insert(schema.outboxEvent)
        .values([
          ...[event(told.yes, ago(31)), event(told.no, ago(31)), event(kept.event, ago(29))],
          event(kept.waiting, null),
        ]);
      await tx.insert(schema.plugin).values({
        ...{ id: told.plugin, orgId: b.orgId, key: "pms", manifest: {}, secretEnc: "x" },
        endpointUrl: "https://plugin.example",
      });
      // a plugin that could not be reached is still told what happened
      await tx.insert(schema.pluginDelivery).values({
        ...{ id: Id.next(), orgId: b.orgId, pluginId: told.plugin, eventId: told.no },
        ...{ eventType: "x", state: "failed" },
      });
      await tx.insert(schema.processedEvent).values([
        { orgId: b.orgId, consumer: "x", dedupeKey: seen.old, processedAt: ago(31) },
        { orgId: b.orgId, consumer: "x", dedupeKey: seen.fresh, processedAt: ago(29) },
      ]);
      const notice = { ...mine, event: "ari", payload: {}, state: "processed" };
      await tx.insert(schema.inboundWebhook).values([
        { ...notice, id: hook.old, dedupeKey: hook.old, receivedAt: ago(91) },
        { ...notice, id: hook.fresh, dedupeKey: hook.fresh, receivedAt: ago(89) },
      ]);
      const notNow = {
        ...{ ...mine, pressId: Id.next(), key: "x" },
        ...{ kind: "gap" as const, decision: "hidden" as const },
      };
      await tx.insert(schema.opportunityDecision).values([
        { ...notNow, id: decided.old, decidedAt: ago(401) },
        { ...notNow, id: decided.fresh, decidedAt: ago(399) },
      ]);
      // what a guest asked, and what became of it: the conversation itself stays
      const threadId = Id.next();
      await tx.insert(schema.messageThread).values({
        ...{
          ...mine,
          id: threadId,
          provider: "booking_com",
          providerThreadId: "t",
          kind: "booking",
        },
      });
      for (const [id, createdAt] of [
        [answered.old, ago(401)],
        [answered.fresh, ago(399)],
      ] as const) {
        await tx.insert(schema.message).values({
          ...{ id, orgId: b.orgId, threadId, kind: "guest_message", direction: "inbound" },
          ...{ authorType: "guest", sentAt: createdAt, deliveryState: "received" },
          bodyEnc: await b.crypto.seal("Is there parking?"),
        });
        await tx.insert(schema.autoAnswer).values({
          ...{ ...mine, id, threadId, messageId: id, state: "closed", createdAt },
        });
      }
    });

    const gone = { events: 1, webhooks: 1, followed: 1, decisions: 1, answers: 1 };
    expect(await purge()).toEqual({ ...NOTHING, ...gone });
    const left = async (table: string, column: string, ids: string[]) => {
      const rows = await outside((tx) =>
        rawRows<{ id: string }>(
          tx,
          sql`select ${sql.identifier(column)}::text as id from ${sql.identifier(table)} where ${sql.identifier(column)}::text = any(${sql.param(ids)}::text[])`,
        ),
      );
      return rows.map((r) => r.id).sort(byText);
    };
    expect(await left("outbox_event", "id", [told.yes, told.no, kept.event, kept.waiting])).toEqual(
      [told.no, kept.event, kept.waiting].sort(byText),
    );
    expect(await left("inbound_webhook", "id", Object.values(hook))).toEqual([hook.fresh]);
    expect(await left("processed_event", "dedupe_key", Object.values(seen))).toEqual([seen.fresh]);
    expect(await left("opportunity_decision", "id", Object.values(decided))).toEqual([
      decided.fresh,
    ]);
    expect(await left("auto_answer", "id", Object.values(answered))).toEqual([answered.fresh]);
    expect(await left("message", "id", Object.values(answered))).toHaveLength(2);

    // once the plugin has been told, that event goes as well
    await outside((tx) =>
      tx.execute(sql`update plugin_delivery set state = 'delivered' where event_id = ${told.no}`),
    );
    expect(await purge()).toMatchObject({ events: 1 });
  });

  it("photos of a clean go after ninety days, those of something broken a month after its repair, and with them why somebody could not come", async () => {
    const ana = Id.next();
    const taken = { hall: Id.next(), open: Id.next(), mended: Id.next(), lately: Id.next() };
    const said = [
      { by: ana, at: ago(100), why: "At the hospital" },
      { by: Id.next(), at: ago(99) },
    ];
    const cleanId = await b.inOrg(async (tx) => {
      const ops = new DrizzleOperationsRepository(tx, b.orgId);
      const [unit] = await rawRows<{ id: string }>(
        tx,
        sql`select id from unit where property_id = ${at.propertyId}`,
      );
      const clean = async (date: string) =>
        ops.addClean({
          ...{ propertyId: at.propertyId, unitId: unit!.id, date, type: "deep", notes: null },
          ...{ from: "10:00", to: "15:00", assigneeId: null, crewId: null },
        });
      const [old, recent] = [await clean(b.night(-91)), await clean(b.night(-89))];
      for (const id of [old!, recent!])
        await tx
          .update(schema.turnoverTask)
          .set({ declined: said })
          .where(eq(schema.turnoverTask.id, id));
      const broken = async (closedAt: string | null) => {
        const id = Id.next();
        const what = { reportedVia: "staff", severity: "normal", category: "general" };
        await ops.insertIssue({
          ...{ id, propertyId: at.propertyId, unitId: unit!.id, ...what, description: "Lamp" },
        });
        await tx
          .update(schema.maintenanceIssue)
          .set({ closedAt, state: closedAt ? "closed" : "open" })
          .where(eq(schema.maintenanceIssue.id, id));
        return id;
      };
      const photo = (id: string, issueId: string | null) => ({
        ...{ id, orgId: b.orgId, taskId: old!, issueId, bytes: Uint8Array.from([1]), size: 1 },
        ...{ sha256: id, takenAt: ago(91), createdAt: ago(91) },
      });
      await tx
        .insert(schema.cleanPhoto)
        .values([
          photo(taken.hall, null),
          photo(taken.open, await broken(null)),
          photo(taken.mended, await broken(ago(31))),
          photo(taken.lately, await broken(ago(29))),
        ]);
      return { old: old!, recent: recent! };
    });

    expect(await purge()).toMatchObject({ photos: 2, reasons: 1 });
    const left = await outside((tx) =>
      rawRows<{ id: string }>(tx, sql`select id from clean_photo where org_id = ${b.orgId}`),
    );
    expect(left.map((p) => p.id).sort(byText)).toEqual([taken.open, taken.lately].sort(byText));
    const declined = async (id: string) => {
      const task = await b.inOrg((tx) => new DrizzleOperationsRepository(tx, b.orgId).task(id));
      return task!.declined.map((d) => d.why);
    };
    // that they could not is still there, in the same order
    expect(await declined(cleanId.old)).toEqual([null, null]);
    expect(await declined(cleanId.recent)).toEqual([null, "At the hospital"]);
    expect(await purge()).toMatchObject({ photos: 0, reasons: 0 });
  });

  it("an account's export is emptied after thirty days, and what somebody typed at the checkout a month after they left", async () => {
    const id = await b.inOrg((tx) =>
      new DrizzlePlatformRepository(tx, b.orgId, b.crypto).requestExport(Id.next()),
    );
    expect(await runExports(b.worker, b.orgId)).toBe(1);
    const hold = { left: Id.next(), booked: Id.next(), paid: Id.next() };
    await b.inOrg(async (tx) => {
      const typed = await b.crypto.seal(JSON.stringify(ZEPH));
      const one = {
        ...{ orgId: b.orgId, propertyId: at.propertyId, roomTypeId: at.room, ratePlanId: at.plan },
        ...{ arrivalDate: b.night(5), departureDate: b.night(6), adults: 1, quote: {} },
        ...{ guestEnc: typed, expiresAt: b.clock.now().toString() },
      };
      await tx.insert(schema.bookingHold).values([
        { ...one, id: hold.left, state: "expired" },
        { ...one, id: hold.booked, state: "converted" },
        { ...one, id: hold.paid, state: "expired" },
      ]);
      // paid when the room was gone, and the card will not take it back
      await tx.insert(schema.paymentAttempt).values({
        ...{ id: Id.next(), orgId: b.orgId, holdId: hold.paid, amountMinor: 10_000 },
        ...{ currency: "EUR", provider: "fake", source: "guest", createdAt: one.expiresAt },
        ...{ state: "returning", failure: "expired_or_canceled_card", settledAt: one.expiresAt },
      });
    });
    const typedBy = (holdId: string) =>
      b.inOrg((tx) => new DrizzleBookingEngineRepository(tx, b.orgId, b.crypto).hold(holdId));
    const has = async () => {
      const [row] = await outside((tx) =>
        rawRows<{ state: string; there: boolean }>(
          tx,
          sql`select state, bundle is not null as there from data_export where id = ${id}`,
        ),
      );
      return row;
    };

    b.clock.advance({ hours: 24 * 29 });
    expect(await purge()).toMatchObject({ exports: 0, holds: 0 });
    expect(await has()).toEqual({ state: "ready", there: true });
    expect((await typedBy(hold.left))?.guest?.surname).toBe("Quillfeather");

    b.clock.advance({ hours: 24 * 2 });
    expect(await purge()).toMatchObject({ exports: 1, holds: 2 });
    expect(await has()).toEqual({ state: "expired", there: false });
    expect((await typedBy(hold.left))?.guest).toBeNull();
    expect(await purge()).toMatchObject({ exports: 0, holds: 0 });

    // as long as somebody has money to come from us we know whose it is, and no longer
    expect((await typedBy(hold.paid))?.guest?.surname).toBe("Quillfeather");
    await b.inOrg((tx) =>
      tx.execute(sql`update payment_attempt set state = 'returned' where hold_id = ${hold.paid}`),
    );
    expect(await purge()).toMatchObject({ holds: 1 });
  });

  it("guests go as long after they were last here as their host said, and nobody goes unasked", async () => {
    // they leave after everybody of the tests before
    const said = b.fake.emitBooking({
      ...{ ...stay(7), customer: ZEPH },
      told: { wishes: ["lame leg"] },
    });
    await arrive();
    const talk = { propertyId: at.remote.property, guestName: "Zephyrine Quillfeather" };
    const { threadId } = b.fake.emitGuestMessage({
      ...{ ...talk, bookingId: said.bookingId, body: "It is 911 222 333" },
    });
    b.fake.emitGuestMessage({ ...talk, body: "Zephyrine asks, and never books" });
    await arrive();
    const keep = (kept: Parameters<typeof keepGuests>[1]) =>
      b.inOrg((tx) => keepGuests({ tx, orgId: b.orgId }, kept));
    const org = (state: string) =>
      outside((tx) =>
        tx.execute(sql`update organization set state = ${state} where id = ${b.orgId}`),
      );
    const names = [...WHO, "Oldfeather"];
    const day = forgetOn(b.night(9), 13);
    const { bookingId } = said;
    const left = () =>
      b.inOrg((tx) =>
        rawRows(
          tx,
          sql`select b.departure_date::text as "to", b.total_amount_minor::int as total, g.erased_at is not null as erased, g.country
              from booking b join guest g on g.id = b.guest_id where b.channex_booking_id = ${bookingId}`,
        ),
      );
    const stood = { to: b.night(9), total: 20_000, country: "PT" };
    b.clock.set(`${LocalDate.parse(day).minusDays(1).toString()}T04:40:00Z`);
    // the day before, only who asked and never came is long enough ago
    await keep(13);
    expect((await purge()).guests).toBeGreaterThan(0);
    expect(await columnsWith(b.db, ["asks, and never books"])).toEqual([]);
    expect(await left()).toEqual([{ ...stood, erased: false }]);
    b.clock.set(`${day}T04:40:00Z`);
    await keep("never");
    expect(await purge()).toMatchObject({ guests: 0 });
    // the export of an account that is closing has to be whole
    await keep(13);
    await org("offboarding");
    expect(await purge()).toMatchObject({ guests: 0 });
    await org("active");
    expect(await columnsWith(b.db, names)).not.toEqual([]);

    expect((await purge()).guests).toBeGreaterThan(0);
    expect(await columnsWith(b.db, names)).toEqual([]);
    expect(await left()).toEqual([{ ...stood, erased: true }]);
    // that it was done is on record, and not who it was
    const [entry] = await b.inOrg((tx) =>
      rawRows<{ action: string; after: Record<string, number> }>(
        tx,
        sql`select action, after from audit_log where action = 'guest:forget' order by occurred_at desc limit 1`,
      ),
    );
    // one person, with the stay they cancelled in the first test
    expect(entry?.after).toMatchObject({ months: 13, guests: 1, bookings: 2 });
    expect(await purge()).toEqual(NOTHING);
    // and when the channel reads the same conversation to us again, nothing comes back
    b.fake.emitHostReply({ threadId, body: "Answered on the channel itself" });
    await arrive();
    expect(await columnsWith(b.db, ["Answered on"])).toEqual([]);
    expect(await columnsWith(b.db, names)).toEqual([]);
  });
});
