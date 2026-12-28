import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { byText, canForget, Id } from "@pms/core";
import { sql } from "drizzle-orm";
import * as s from "../schema/index.js";
import { rawRows, withoutTenant, type Tx } from "../tenant.js";
import { GuestBook, type Customer } from "../testing/guest-book.js";
import { columnsWith } from "../testing/index.js";
import { guestCopy } from "./guest-copy.js";
import {
  forgetGuests,
  forgetPassersBy,
  guestHoldings,
  guestsDue,
  guestsToForget,
  lastHeardOn,
  withdrawExports,
} from "./guest-erasure.js";
import { DrizzleMessagingRepository } from "./messaging.js";

/**
 * Spec 08 GST-6 and spec 13 §13.3: nothing says who a forgotten guest was, everything the accounts
 * need stays, and no channel brings them back by repeating itself.
 */
const ZEPH: Customer = {
  ...{ name: "Zephyrine", surname: "Quillfeather", country: "FR", language: "fr" },
  ...{ email: "zephyrine.q@posteo.example", phone: "+33 6 98 76 54 32" },
  address: { line: "7 rue des Tamaris", postcode: "13008", city: "Marseille" },
  company: { name: "Tournesol SARL" },
};
const BO: Customer = { name: "Bo", surname: "Bystander", email: "bo@bystander.example" };
/** Who they are, and one word for each thing that was said by them, to them or about them. */
const WORDS = [
  ...["zephyrine", "quillfeather", "posteo", "98 76 54", "tamaris", "tournesol"],
  ...["trampoline", "pogostick", "vuvuzela", "hovercraft", "snorkel", "periscope", "xylophone"],
  ...["flamingo", "marmalade", "kazoo", "didgeridoo", "4242", "passport"],
];

let book: GuestBook;
const run = <T>(fn: (tx: Tx) => Promise<T>) => book.run(fn);
const inbox = <T>(fn: (m: DrizzleMessagingRepository) => Promise<T>) =>
  run((tx) => fn(new DrizzleMessagingRepository(tx, book.org, book.crypto)));
const conversations = () =>
  inbox((m) => m.list({ view: "all", userId: Id.next(), nowIso: book.now, today: book.today }));
/** As the button does it: what waits to be downloaded holds them, too. */
const forget = (person: string, at = book.now) =>
  book.desk(async (desk) => {
    const gone = await forgetGuests(desk, [person], at);
    await withdrawExports(desk);
    return gone;
  });

/** Every column of the whole database that holds one of these words, sealed ones opened. */
async function tellsOf(words: readonly string[]): Promise<string[]> {
  const found = new Set(await columnsWith(book.handle.db, words));
  await withoutTenant(book.handle.db, async (tx) => {
    const sealed = await rawRows<{ t: string; c: string }>(
      tx,
      sql`select table_name as t, column_name as c from information_schema.columns
          where table_schema = 'public' and (column_name like '%\\_enc' or column_name in ('raw_sealed', 'bundle'))`,
    );
    for (const { t, c } of sealed) {
      const rows = await rawRows<{ v: string }>(
        tx,
        sql`select distinct ${sql.identifier(c)} as v from ${sql.identifier(t)} where ${sql.identifier(c)} is not null`,
      );
      for (const { v } of rows) {
        const open = (await book.crypto.open(v)).toLowerCase();
        if (words.some((w) => open.includes(w))) found.add(`${t}.${c}`);
      }
    }
  });
  return [...found].sort(byText);
}

const ids = () => ({ id: Id.next(), orgId: book.org });
const seal = (text: string) => book.crypto.seal(text);

/** Two stays of one guest, with everything about them that this product can write down. */
async function everythingOf(who: Customer) {
  const wishes = ["A trampoline in the garden"];
  const first = await book.say(who, { more: { wishes } });
  const second = await book.say(
    { ...who, email: "zephyrine.77@guest.booking.com" },
    { from: "2026-11-02", to: "2026-11-04", ota: "Expedia" },
  );
  const [row, person] = [await book.rowOf(first), await book.personOf(first)];
  const thread = Id.next();
  const at = "2026-10-01T09:00:00Z";
  await run(async (tx) => {
    // as it was written before 0040, until the night job comes by
    const { raw, ...normalised } = book.revision(who, { more: { wishes } });
    await tx.insert(s.bookingRevision).values({
      ...{ ...ids(), propertyId: book.property, bookingId: first, normalised, rawPayload: raw },
      ...{ channexRevisionId: normalised.revisionId, systemId: normalised.systemId },
      ...{ revisionType: "new", insertedAt: normalised.insertedAt, diffFromPrevious: null },
    });
    await tx.insert(s.messageThread).values({
      ...{ id: thread, orgId: book.org, propertyId: book.property, provider: "booking_com" },
      ...{ providerThreadId: `t-${first}`, bookingId: first, guestId: row, kind: "booking" },
      ...{ guestNameEnc: await seal(`${who.name} ${who.surname}`), guestLanguage: "fr" },
      ...{ tags: ["periscope"], unreadCount: 2, lastInboundAt: at, lastMessageAt: at },
      ...{ firstResponseDueAt: at },
    });
    const messages = [
      { direction: "inbound", authorType: "guest", text: "May I bring my vuvuzela?" },
      { direction: "outbound", authorType: "staff", text: "Only with your hovercraft." },
    ].map((m) => ({ ...ids(), ...m }));
    for (const [i, { text, ...m }] of messages.entries())
      await tx.insert(s.message).values({
        ...m,
        ...{ threadId: thread, kind: "guest_message", bodyEnc: await seal(text), sentAt: at },
        ...{ providerMessageId: `m-${String(i)}-${first}`, deliveryState: i ? "sent" : "received" },
      });
    await tx.insert(s.message).values([
      {
        ...{ ...ids(), threadId: thread, kind: "guest_message", direction: "outbound" },
        ...{ authorType: "automation", bodyEnc: await seal("Bring the hovercraft"), sentAt: at },
        deliveryState: "queued",
      },
      {
        ...{ ...ids(), threadId: thread, kind: "note", authorType: "staff", sentAt: at },
        bodyEnc: await seal("Plays the xylophone at night"),
      },
    ]);
    await tx.insert(s.attachment).values({
      ...{ ...ids(), threadId: thread, messageId: messages[0]!.id, contentType: "image/png" },
      ...{ filename: "vuvuzela.png", storageRef: "provider:1", providerRef: "1" },
    });
    await tx.insert(s.note).values([
      { ...ids(), subjectType: "booking", subjectId: first, body: "Lost a snorkel" },
      { ...ids(), subjectType: "guest", subjectId: row, body: "Snorkel is at home", pinned: true },
    ]);
    await tx.insert(s.preCheckin).values({
      ...{ bookingId: first, orgId: book.org, completedAt: at, arrivalTime: "15:00" },
      ...{ guests: [{ name: who.name, surname: who.surname }], idDocumentRef: "passport-1" },
      ...{ preferences: "A pogostick", preferencesEnc: await seal("A pogostick") },
    });
    const review = Id.next();
    await tx.insert(s.review).values({
      ...{ id: review, orgId: book.org, propertyId: book.property, bookingId: first },
      ...{ providerReviewId: `r-${first}`, ota: "booking_com", rating: 9, insertedAt: at },
      ...{ body: "A flamingo in every room", guestNameEnc: await seal(who.name) },
      ...{ responseState: "queued", responseDueAt: at, guestReviewState: "queued" },
      guestReview: { publicReview: "Plays the kazoo well" },
    });
    await tx.insert(s.reviewResponse).values({
      ...{ ...ids(), reviewId: review, body: "Thank you for the marmalade" },
    });
    await tx.insert(s.bookingRequest).values({
      ...{ ...ids(), propertyId: book.property, bookingId: first, threadId: thread },
      ...{ providerEventId: `e-${first}`, kind: "reservation_request", state: "declined" },
      ...{ providerInsertedAt: at, guestNameEnc: await seal(who.name) },
      details: { guestName: who.name, nights: 2 },
      resolution: { accept: false, messageToGuest: "No didgeridoo please" },
    });
    const when = { arrivalDate: "2027-01-02", departureDate: "2027-01-04", expiresAt: at };
    const held = { ...when, propertyId: book.property, roomTypeId: book.roomType };
    for (const bookingId of [first, null])
      await tx.insert(s.bookingHold).values({
        ...{ ...ids(), ...held, ratePlanId: book.plan, adults: 2, quote: {}, bookingId },
        guestEnc: await seal(JSON.stringify({ name: who.name, email: who.email })),
      });
    await tx.insert(s.guestSession).values({
      ...{ ...ids(), bookingId: first, tokenHash: `hash-${first}`, expiresAt: at },
    });
    await tx.insert(s.paymentInstrument).values({
      ...{ ...ids(), bookingId: first, cardType: "visa", maskedNumber: "**** 4242" },
      ...{ expiry: "10/30", cardholder: who.name, provider: "stripe", consentAt: at },
      ...{ customerRef: "cus_4242", providerTokenRef: "pm_4242" },
    });
    await tx.insert(s.dataExport).values({
      ...{ ...ids(), state: "ready", bundle: await seal(JSON.stringify({ guests: [who] })) },
    });
    await tx.execute(
      sql`update guest set barred_at = ${at}, barred_why_enc = ${await seal("Threw a flamingo")} where id = ${row}`,
    );
  });
  return { first, second, person, thread };
}

/** The books: a paid bill, an invoice, and a statement the owner of the house has already got. */
async function accounts(bookingId: string) {
  const [folio, statement, line] = [Id.next(), Id.next(), Id.next()];
  await run(async (tx) => {
    const common = { orgId: book.org, propertyId: book.property, currency: "EUR" };
    await tx.insert(s.folio).values({ id: folio, ...common, bookingId });
    await tx.insert(s.folioLine).values({
      ...{ ...ids(), folioId: folio, kind: "room", description: "Night", date: "2026-10-04" },
      amountMinor: 20_000,
    });
    await tx.insert(s.payment).values({
      ...{ ...ids(), folioId: folio, method: "card", amountMinor: 20_000, state: "captured" },
    });
    const ownerId = Id.next();
    await tx.insert(s.owner).values({ id: ownerId, orgId: book.org, name: "Olga Owner" });
    await tx.insert(s.ownerStatement).values({
      ...{ id: statement, ...common, ownerId, agreementKey: Id.next(), totals: {} },
      ...{ periodFrom: "2026-10-01", periodTo: "2026-11-01", inputHash: "h" },
    });
    await tx.insert(s.ownerStatementLine).values({
      ...{ id: line, orgId: book.org, statementId: statement, seq: 1, kind: "booking_revenue" },
      ...{ date: "2026-10-04", description: "Zephyrine Q. · Booking.com · night 2026-10-04" },
      ...{ amountMinor: 20_000, agreementVersion: 1, bookingId },
    });
    await tx.execute(sql`update owner_statement set state = 'sent' where id = ${statement}`);
  });
  return line;
}

const read = <T extends object>(query: ReturnType<typeof sql>) =>
  run((tx) => rawRows<T>(tx, query));
/** What a stay was, without who it was. */
const stays = () =>
  read(sql`select b.id, b.status, b.arrival_date::text, b.departure_date::text, b.total_amount_minor, b.ota_reservation_code, b.arrival_hour, b.ota_name,
             (select jsonb_agg(d.amount_minor) from booking_room_day d join booking_room br on br.id = d.booking_room_id where br.booking_id = b.id) as nights,
             (select count(*)::int from booking_revision r where r.booking_id = b.id) as revisions
           from booking b order by b.id`);
const books = () =>
  read(sql`select l.id, l.amount_minor, l.date::text from folio_line l
           union all select p.id, p.amount_minor, p.received_at::date::text from payment p
           union all select x.id, x.amount_minor, x.date::text from owner_statement_line x order by 1`);

beforeAll(async () => {
  book = await GuestBook.open("org-erasure");
});
afterAll(() => book.close());

describe("forgetting a guest (GST-6)", () => {
  it("leaves no word of them anywhere, and every stay, night and amount", async () => {
    const { first, second, person, thread } = await everythingOf(ZEPH);
    const bo = await book.say(BO, { from: "2026-12-01", to: "2026-12-03" });
    const line = await accounts(first);
    expect(await book.personOf(second)).toBe(person);
    // the test is worth something only when they stand everywhere first
    expect(await tellsOf(WORDS)).toEqual([
      "attachment.filename",
      "booking.address_enc",
      "booking.wishes_enc",
      "booking_hold.guest_enc",
      "booking_request.details",
      "booking_request.guest_name_enc",
      "booking_request.resolution",
      "booking_revision.normalised",
      "booking_revision.raw_payload",
      "booking_revision.raw_sealed",
      "booking_room.guest_names",
      "data_export.bundle",
      "guest.barred_why_enc",
      "guest.email_enc",
      "guest.email_key",
      "guest.name_enc",
      "guest.name_key",
      "guest.phone_enc",
      "guest.surname_enc",
      "message.body_enc",
      "message_thread.guest_name_enc",
      "message_thread.tags",
      "note.body",
      "owner_statement_line.description",
      "payment_instrument.cardholder",
      "payment_instrument.customer_ref",
      "payment_instrument.masked_number",
      "payment_instrument.provider_token_ref",
      "pre_checkin.guests",
      "pre_checkin.id_document_ref",
      "pre_checkin.preferences",
      "pre_checkin.preferences_enc",
      "review.body",
      "review.guest_name_enc",
      "review.guest_review",
      "review_response.body",
    ]);
    const before = [await stays(), await books()];

    expect(await forget(person)).toEqual({
      ...{ guests: 2, bookings: 2, messages: 3, notes: 3, reviews: 1 },
    });

    expect(await tellsOf(WORDS)).toEqual([]);
    expect([await stays(), await books()]).toEqual(before);
    expect(await read(sql`select description from owner_statement_line`)).toEqual([
      { description: "Guest · Booking.com · night 2026-10-04" },
    ]);
    // how fast they were answered stays in the figures, and nothing is left to send
    expect(
      await read(
        sql`select direction, delivery_state from message where thread_id = ${thread} order by 1, 2`,
      ),
    ).toEqual([
      { direction: "inbound", delivery_state: "received" },
      { direction: "outbound", delivery_state: "failed" },
      { direction: "outbound", delivery_state: "sent" },
    ]);
    expect(
      await read(
        sql`select rating, response_state, guest_review_state, can_respond from review where booking_id = ${first}`,
      ),
    ).toEqual([
      ...[{ rating: 9, response_state: "not_supported" }].map((r) => ({
        ...r,
        ...{ guest_review_state: null, can_respond: false },
      })),
    ]);
    // each stay stands for itself: that two were one person's is a thing about them, too
    expect(await book.rowOf(first)).not.toBe(await book.rowOf(second));
    expect(await read(sql`select count(*)::int as n from guest where same_as is not null`)).toEqual(
      [{ n: 0 }],
    );
    expect((await book.see()).rows.map((g) => g.name)).toEqual(["Bo Bystander"]);
    expect(await book.bookedAs(bo)).toMatchObject({ email: "bo@bystander.example" });
    // INV-13: nothing else about a statement that was sent can change
    for (const change of [
      sql`amount_minor = 1`,
      sql`description = 'Guest · Vrbo · night 2026-10-04'`,
      sql`description = 'Somebody'`,
    ])
      await expect(
        run((tx) => tx.execute(sql`update owner_statement_line set ${change} where id = ${line}`)),
      ).rejects.toThrow(/INV-13/);
  });

  it("takes nothing back in when a channel repeats itself", async () => {
    const id = "cx-again";
    const first = await book.say(ZEPH, { id, from: "2026-09-01", to: "2026-09-03" });
    const talk = {
      ...{ id: "t-again", bookingId: id, provider: "Booking.com", guestLanguage: "fr" },
      guestName: "Zephyrine Quillfeather",
      messages: [
        {
          ...{ id: "in-1", direction: "inbound" as const, body: "A vuvuzela?" },
          sentAt: "2026-09-01T10:00:00.000000",
        },
      ],
    };
    const review = {
      ...{ id: "rev-again", bookingId: id, rating: 8, text: "Flamingo!", ota: "Booking.com" },
      ...{ insertedAt: "2026-09-05T10:00:00Z", guestName: "Zephyrine" },
    };
    const request = {
      ...{ id: "ask-again", kind: "alteration_request" as const, bookingId: id, resolved: false },
      ...{ insertedAt: "2026-08-20T10:00:00Z", details: { guestName: "Zephyrine", nights: 2 } },
    };
    const sync = () =>
      inbox(async (m) => {
        await m.upsertFromProvider(book.property, talk, book.now);
        await m.upsertReview(book.property, review, book.now);
        await m.upsertRequest(book.property, request, book.now);
      });
    await sync();
    expect((await tellsOf(WORDS)).length).toBeGreaterThan(8);
    await forget(await book.personOf(first));
    expect(await tellsOf(WORDS)).toEqual([]);

    await sync();
    // even when the conversation or the review was never here before
    await inbox((m) => m.upsertFromProvider(book.property, { ...talk, id: "t-other" }, book.now));
    await inbox((m) => m.upsertReview(book.property, { ...review, id: "rev-other" }, book.now));
    await inbox((m) => m.upsertRequest(book.property, { ...request, id: "ask-2" }, book.now));
    // a late word about a stay that is over: it counts, but not who it was
    await book.say(ZEPH, { id, status: "cancelled", from: "2026-09-01", to: "2026-09-03" });
    expect(await tellsOf(WORDS)).toEqual([]);
    expect(await read(sql`select status from booking where id = ${first}`)).toEqual([
      { status: "cancelled" },
    ]);
    expect(
      await read(
        sql`select rating, body, can_respond, response_state from review where booking_id = ${first} order by provider_review_id`,
      ),
    ).toEqual([
      { rating: 8, body: "", can_respond: false, response_state: "not_supported" },
      { rating: 8, body: "", can_respond: false, response_state: "not_supported" },
    ]);
    expect((await conversations()).filter((t) => t.bookingId === first)).toEqual([]);
  });

  it("starts anew when they write or book again", async () => {
    const id = "cx-anew";
    const first = await book.say(ZEPH, { id, from: "2026-09-10", to: "2026-09-12" });
    const said = (n: string, sentAt: string) => ({
      ...{ id: n, direction: "inbound" as const, body: `Snorkel ${n}`, sentAt },
    });
    const talk = (...messages: ReturnType<typeof said>[]) => ({
      ...{ id: "t-anew", bookingId: id, provider: "Booking.com", messages },
      guestName: "Zephyrine Quillfeather",
    });
    const old = said("one", "2026-09-10T10:00:00.000000");
    const sync = (...m: ReturnType<typeof said>[]) =>
      inbox((x) => x.upsertFromProvider(book.property, talk(...m), book.now));
    const { threadId } = await sync(old);
    await forget(await book.personOf(first), "2026-12-01T08:00:00Z");
    expect((await inbox((m) => m.detail(threadId, book.now)))?.messages).toEqual([]);

    // they ask for the hat they forgot: what they say now is here, and nothing of before
    await sync(old, said("two", "2026-12-05T10:00:00.000000"));
    const thread = await inbox((m) => m.detail(threadId, book.now));
    expect(thread).toMatchObject({ guestName: "Zephyrine Quillfeather", state: "open" });
    expect(thread?.messages.map((m) => m.body)).toEqual(["Snorkel two"]);
    expect((await conversations()).map((t) => t.id)).toContain(threadId);

    // a new stay is a new guest, who was never here
    const again = await book.say(ZEPH, { from: "2027-02-01", to: "2027-02-03" });
    expect(await book.bookedAs(again)).toMatchObject({ name: "Zephyrine", country: "FR" });
    const list = await book.see({ q: "quillfeather" });
    expect(list.rows).toMatchObject([{ figures: { stays: 1, toCome: 1, first: null } }]);
  });

  it("says what there is about somebody, and what stands against forgetting them", async () => {
    const { first, person } = await everythingOf({ ...ZEPH, email: "zeph@tellme.example" });
    await accounts(first);
    // a guest who asks gets to read all of it (GST-7): what they said, and what was said of them
    const copy = (await book.desk((desk) => guestCopy(desk, person)))!;
    const said = JSON.stringify(copy).toLowerCase();
    const inside = WORDS.map((w) => (w === "posteo" ? "tellme" : w)).filter(
      (w) => w !== "passport",
    );
    expect(inside.filter((w) => !said.includes(w))).toEqual([]);
    const stay = copy.stays.find((x) => x.invoices.length + x.payments.length > 0);
    expect(stay).toMatchObject({
      ...{ property: "Loft", channel: "Booking.com", status: "confirmed", price: "200.00" },
      ...{ arrival: "2026-10-04", departure: "2026-10-06", currency: "EUR", adults: 2 },
      ...{ guests: ["Zephyrine Quillfeather"], company: { name: "Tournesol SARL" } },
      askedFor: ["A trampoline in the garden", "A pogostick"],
      bill: [{ on: "2026-10-04", kind: "room", what: "Night", amount: "200.00" }],
      payments: [{ how: "card", amount: "200.00", reason: null }],
      cards: [{ card: "Visa •••• 4242", expiry: "10/30", keptSince: "2026-10-01T09:00:00Z" }],
    });
    expect(copy.messages.map((m) => [m.from, m.text, m.files])).toEqual([
      ["guest", "May I bring my vuvuzela?", ["vuvuzela.png"]],
      ["host", "Only with your hovercraft.", []],
    ]);
    const about = (today: string) => run((tx) => guestHoldings({ tx }, person, today));
    const all = await about(book.today);
    expect(all).toEqual({
      ...{ bookings: all.bookings, messages: 3, files: 1, notes: 3, reviews: 1, arrivalForms: 1 },
      ...{ told: all.told, cards: 1, invoices: 0, payments: 1, statements: 1 },
      ...{ channels: expect.arrayContaining(["Booking.com", "Expedia"]), processors: ["stripe"] },
      needed: expect.any(Array),
    });
    expect(all.bookings).toBeGreaterThanOrEqual(2);
    // on the day they leave they are still here
    expect((await about("2026-10-06")).needed).toContain("to_come");
    expect((await about("2027-02-04")).needed).not.toContain("to_come");
    const held = { state: "held", how: "cash", heldAt: book.now, returnOn: "2027-01-01" };
    await run((tx) =>
      tx.insert(s.deposit).values({
        ...{ ...ids(), bookingId: first, amountMinor: 10_000, currency: "EUR", ...held },
        ...{ opensDaysBefore: 2, returnDaysAfter: 1 },
      }),
    );
    const { needed } = await about("2027-02-04");
    expect(needed).toContain("deposit");
    expect(canForget(needed)).toBe(false);
  });
});

describe("who is forgotten by themselves (spec 13 §13.4)", () => {
  /** Everybody of the tests before is gone; what follows is about these alone. */
  beforeEach(() =>
    run(async (tx) => {
      await tx.execute(sql`delete from deposit`);
      await tx.execute(sql`update booking set guest_id = null`);
      await tx.execute(
        sql`update message_thread set guest_id = null, booking_id = null, erased_at = null`,
      );
      await tx.execute(sql`delete from guest`);
    }),
  );
  const mail = (name: string) => `${name.toLowerCase()}@${name.toLowerCase()}.example`;
  const guest = (name: string): Customer => ({ name, surname: "Testperson", email: mail(name) });
  const due = (until: string, limit = 50) =>
    book.desk(async (desk) => {
      const names: string[] = [];
      for (const id of await guestsToForget(desk, { until, limit }))
        names.push((await book.guests((g) => g.rowsOfPerson(id)))[0]!.name);
      return names;
    });
  const counted = async (until: string) =>
    (await run((tx) => guestsDue({ tx }, ["2000-01-01", until])))[1];

  it("those whose last stay and last word are long enough ago, the longest first", async () => {
    const old = { from: "2023-05-01", to: "2023-05-04" };
    await book.say(guest("Early"), { from: "2022-01-01", to: "2022-01-05" });
    await book.say(guest("Onthedot"), { from: "2024-10-30", to: "2024-11-28" });
    await book.say(guest("Daylater"), { from: "2024-10-30", to: "2024-11-29" });
    // came back since, on another channel
    await book.say(guest("Returning"), old);
    await book.say(guest("Returning"), { from: "2025-08-01", to: "2025-08-03", ota: "Direct" });
    // asked for a lost hat a year after
    const wrote = await book.say(guest("Writing"), { ...old, id: "cx-writing" });
    await inbox((m) =>
      m.upsertFromProvider(
        book.property,
        {
          ...{ id: "t-writing", bookingId: "cx-writing", provider: "Booking.com" },
          messages: [
            { id: "h", direction: "inbound", body: "My hat?", sentAt: "2024-12-24T10:00:00Z" },
          ],
        },
        book.now,
      ),
    );
    const until = "2024-11-28";
    expect(await due(until)).toEqual(["Early", "Onthedot"]);
    expect(await due(until, 1)).toEqual(["Early"]);
    expect(await counted(until)).toEqual({ due: 2, kept: 0 });
    expect(await due("2024-11-29")).toEqual(["Early", "Onthedot", "Daylater"]);
    expect(await due("2024-12-24")).toEqual(["Early", "Onthedot", "Daylater", "Writing"]);

    // the day their page counts from is the one the night counts from
    const heard = async (name: string) => {
      const [g] = (await book.see({ q: name })).rows;
      return run((tx) => lastHeardOn({ tx }, g!.id));
    };
    expect(await heard("Early")).toBe("2022-01-05");
    expect(await heard("Returning")).toBe("2025-08-03");
    expect(await heard("Writing")).toBe("2024-12-24");

    // somebody nobody wants back is needed as long as that is so, and so is a deposit
    const early = (await book.see({ q: "early" })).rows[0]!.id;
    await book.guests((g) => g.bar(early, { why: "Party", by: null, at: book.now }));
    const held = { state: "held", how: "cash", heldAt: book.now, returnOn: "2027-01-01" };
    await run((tx) =>
      tx.insert(s.deposit).values({
        ...{ ...ids(), bookingId: wrote, amountMinor: 10_000, currency: "EUR", ...held },
        ...{ opensDaysBefore: 2, returnDaysAfter: 1 },
      }),
    );
    expect(await due("2024-12-24")).toEqual(["Onthedot", "Daylater"]);
    expect(await counted("2024-12-24")).toEqual({ due: 2, kept: 2 });
  });

  it("and the words of people who only asked, or reviewed a stay nobody knows", async () => {
    const at = (day: string) => `${day}T10:00:00Z`;
    const ask = (id: string, day: string) => ({
      ...{ id, provider: "Airbnb", kind: "inquiry" as const, guestName: "Wanderer" },
      messages: [
        { id: `${id}-1`, direction: "inbound" as const, body: "A saxophone?", sentAt: at(day) },
      ],
    });
    const take = (day: string) =>
      inbox(async (m) => {
        const id = `asked-${day}`;
        await m.upsertFromProvider(book.property, ask(id, day), book.now);
        await m.upsertRequest(
          book.property,
          {
            ...{ id: `req-${day}`, kind: "inquiry", threadId: id, resolved: false },
            ...{ insertedAt: at(day), details: { guestName: "Wanderer" } },
          },
          book.now,
        );
        await m.upsertReview(
          book.property,
          {
            ...{ id: `rev-${day}`, rating: 10, text: "Tambourine!", ota: "Airbnb" },
            ...{ insertedAt: at(day), guestName: "Wanderer" },
          },
          book.now,
        );
      });
    const said = ["wanderer", "saxophone", "tambourine"];
    const pass = () =>
      book.desk((desk) => forgetPassersBy(desk, { until: "2024-11-28", limit: 50 }, book.now));
    await take("2024-11-28");
    expect((await tellsOf(said)).length).toBeGreaterThan(3);
    // the conversation with the request in it, and the review
    expect(await pass()).toBe(2);
    expect(await tellsOf(said)).toEqual([]);
    // the channel shows them again: once more is once more nothing
    await take("2024-11-28");
    expect(await tellsOf(said)).toEqual([]);
    expect(await pass()).toBe(0);
    await take("2024-11-29");
    expect(await pass()).toBe(0);
    expect(await tellsOf(said)).not.toEqual([]);
  });
});
