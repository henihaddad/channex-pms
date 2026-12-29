import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { byText, Id, Money, stayTotalMinor } from "@pms/core";
import { sql } from "drizzle-orm";
import * as s from "../schema/index.js";
import { rawRows, withoutTenant, type Tx } from "../tenant.js";
import { ANA, GuestBook, type Customer, type Said } from "../testing/guest-book.js";
import { guestCopy } from "./guest-copy.js";
import { forgetGuests } from "./guest-erasure.js";
import { GuestStory } from "./guest-story.js";
import { dropGuestsOfNothing, joinAlike, renewGuests } from "./guest-writing.js";
import { GUEST_LISTS, type DrizzleGuestRepository, type GuestCut } from "./guests.js";
import { DrizzleReservationRepository, type ReservationFilters } from "./reservations.js";

/**
 * Spec 03 §3.5a and spec 08 §8.12: every booking says who booked it, people who come back are
 * recognised whichever channel they take, and every join can be taken back.
 */
let book: GuestBook;
const run = <T>(fn: (tx: Tx) => Promise<T>) => book.run(fn);
const guests = <T>(fn: (g: DrizzleGuestRepository) => Promise<T>) => book.guests(fn);
const say = (customer: Customer, over?: Said) => book.say(customer, over);
const rowOf = (bookingId: string) => book.rowOf(bookingId);
const personOf = (bookingId: string) => book.personOf(bookingId);
const bookedAs = (bookingId: string) => book.bookedAs(bookingId);
const see = (over?: Parameters<GuestBook["see"]>[0]) => book.see(over);

beforeAll(async () => {
  book = await GuestBook.open("org-guests");
});
afterAll(() => book.close());
/** Everybody booked before the next test: their stays stay, and nobody knows them any more. */
beforeEach(() =>
  run(async (tx) => {
    await tx.execute(sql`update booking set guest_id = null`);
    await tx.execute(sql`update message_thread set guest_id = null`);
    await tx.execute(sql`delete from guest`);
  }),
);

describe("who booked (GST-1)", () => {
  it("is one person on two channels, and each stay keeps the address that works for it", async () => {
    const lent = { ...ANA, email: "ana.1234@guest.booking.com" };
    const first = await say(lent);
    const back = await say(
      { name: "ANA MARIA", surname: "SILVA", email: "Ana.Silva@gmail.com", phone: "911 222 333" },
      { ota: "Expedia" },
    );
    const direct = await say(
      { name: "Ana", surname: "da Silva", email: "anasilva+hotel@gmail.com" },
      { ota: "Direct" },
    );
    expect(await personOf(back)).toBe(await rowOf(first));
    expect(await personOf(direct)).toBe(await rowOf(first));
    expect(new Set([await rowOf(first), await rowOf(back), await rowOf(direct)]).size).toBe(3);
    expect(await bookedAs(first)).toMatchObject({ email: "ana.1234@guest.booking.com" });
    // what they did not say again is still so
    expect(await bookedAs(back)).toEqual({
      ...{ name: "ANA MARIA", surname: "SILVA", email: "Ana.Silva@gmail.com" },
      ...{ phone: "911 222 333", country: "PT", language: "pt" },
    });
    const { rows } = await see();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      ...{ id: await rowOf(first), name: "Ana da Silva", country: "PT", hasEmail: true },
      figures: { stays: 3, nights: 6, channels: ["booking_com", "expedia", "direct"] },
    });
  });

  it("is somebody else with one address and another name, and without an address", async () => {
    const ana = await say(ANA);
    const joao = await say({ ...ANA, name: "João" });
    const noContact = await say({ name: "Ana", surname: "Silva" });
    const another = await say({ name: "Rui", surname: "Silva" });
    const all = await Promise.all([ana, joao, noContact, another].map(personOf));
    expect(new Set(all).size).toBe(4);
  });

  it("stays who it was when a cancellation names nobody, and follows what the channel corrects", async () => {
    const id = "cx-corrected";
    const booking = await say(ANA, { id });
    const row = await rowOf(booking);
    await say(
      { ...ANA, surname: "Silva Reis", phone: "+351 911 222 334" },
      { id, status: "modified" },
    );
    await say({ name: "", surname: "" }, { id, status: "cancelled" });
    expect(await rowOf(booking)).toBe(row);
    expect(await bookedAs(booking)).toEqual({
      ...ANA,
      ...{ surname: "Silva Reis", phone: "+351 911 222 334" },
    });
    // found under the new number, not under the old one
    const next = await say({ name: "Ana", surname: "Reis", phone: "911222334" });
    expect(await personOf(next)).toBe(row);
    expect(
      await personOf(await say({ name: "Ana", surname: "Silva", phone: "911222333" })),
    ).not.toBe(row);
  });

  it("is recognised once the channel says how to reach them", async () => {
    const known = await say(ANA);
    const id = "cx-later";
    const quiet = await say({ name: "Ana", surname: "Silva" }, { id });
    expect(await personOf(quiet)).not.toBe(await personOf(known));
    await say(ANA, { id, status: "modified" });
    expect(await personOf(quiet)).toBe(await personOf(known));
  });

  it("is another guest when the booking goes to somebody else, and the conversation goes along", async () => {
    const id = "cx-handed-on";
    const booking = await say(ANA, { id });
    const [was, threadId] = [await rowOf(booking), Id.next()];
    await run((tx) =>
      tx.insert(s.messageThread).values({
        ...{ id: threadId, orgId: book.org, propertyId: book.property, provider: "booking_com" },
        ...{ providerThreadId: threadId, bookingId: booking, guestId: was, kind: "booking" },
      }),
    );
    await say({ name: "Rui", surname: "Costa", email: "rui@costa.pt" }, { id, status: "modified" });
    const now = await rowOf(booking);
    expect(now).not.toBe(was);
    expect(await bookedAs(booking)).toMatchObject({ name: "Rui", phone: null, language: null });
    const thread = () =>
      run((tx) =>
        rawRows<{ id: string }>(
          tx,
          sql`select guest_id as id from message_thread where id = ${threadId}`,
        ),
      );
    expect(await thread()).toEqual([{ id: now }]);
    // nobody has anything of the first one any more
    expect(await run((tx) => dropGuestsOfNothing({ tx }))).toBe(1);
    expect(await guests((g) => g.personOf(was))).toBeNull();
    expect(await run((tx) => dropGuestsOfNothing({ tx }))).toBe(0);
  });
});

describe("rows from before every booking had one of its own", () => {
  /** What was written then: one row for everybody with one contact and surname, without marks. */
  const asBefore = (row: string, bookings: string[]) =>
    run(async (tx) => {
      for (const b of bookings)
        await tx.execute(sql`update booking set guest_id = ${row} where id = ${b}`);
      await tx.execute(
        sql`update guest set same_as = null, email_key = null, phone_key = null, name_key = null, keys_version = 0, dedupe_hash = 'h' where id = ${row}`,
      );
      await tx.execute(sql`delete from guest where id <> ${row}`);
    });

  it("get their marks, and what was several people is several again", async () => {
    const smith = (name: string): Customer => ({ name, surname: "Smith" });
    const john = await say(smith("John"));
    const mary = await say(smith("Mary"));
    const none = await say({ name: "Mary", surname: "Smith" }, { ota: "Direct" });
    await asBefore(await rowOf(john), [john, mary, none]);
    // a booking made here came with no message: the room remembers the name
    await run(async (tx) => {
      await tx.execute(
        sql`update booking_revision set raw_sealed = null where booking_id = ${none}`,
      );
    });
    expect(await book.desk((desk) => renewGuests(desk, 500))).toBe(1);
    expect(await bookedAs(john)).toMatchObject({ name: "John" });
    expect(await bookedAs(mary)).toMatchObject({ name: "Mary" });
    expect(await bookedAs(none)).toMatchObject({ name: "Mary" });
    const all = await Promise.all([john, mary, none].map(personOf));
    expect(new Set(all).size).toBe(3);
    expect(await book.desk((desk) => renewGuests(desk, 500))).toBe(0);
  });

  it("stay one person where the address says so", async () => {
    const one = await say(ANA);
    const two = await say({ ...ANA, phone: "0351911222333" }, { ota: "Expedia" });
    const three = await say({ ...ANA, name: "João" }, { ota: "Direct" });
    await asBefore(await rowOf(one), [one, two, three]);
    // a word on one of them before the night has been there does not change the others
    const [cx] = await run((tx) =>
      rawRows<{ id: string }>(
        tx,
        sql`select channex_booking_id as id from booking where id = ${two}`,
      ),
    );
    await say({ ...ANA, email: "ana@work.pt" }, { id: cx!.id, status: "modified" });
    expect(await bookedAs(one)).toMatchObject({ email: "ana.silva@gmail.com" });
    expect(await bookedAs(two)).toMatchObject({ email: "ana@work.pt" });
    expect(await personOf(two)).toBe(await rowOf(one));
    await book.desk((desk) => renewGuests(desk, 500));
    expect(await personOf(two)).toBe(await rowOf(one));
    expect(await personOf(three)).not.toBe(await rowOf(one));
    const left = await run((tx) =>
      rawRows(tx, sql`select 1 from guest where dedupe_hash is not null or keys_version = 0`),
    );
    expect(left).toEqual([]);
  });
});

describe("who is whom (GST-2)", () => {
  const night = () => book.desk(joinAlike);
  const apart = (row: string) =>
    run((tx) => tx.execute(sql`update guest set same_as = null where id = ${row}`));

  it("is settled at night for two bookings that came in at the same moment", async () => {
    const [one, two, three] = [await say(ANA), await say(ANA), await say(ANA)];
    for (const b of [two, three]) await apart(await rowOf(b));
    await say({ ...ANA, name: "Rui", surname: "Costa" });
    expect(await night()).toBe(2);
    expect(await personOf(two)).toBe(await rowOf(one));
    expect(await personOf(three)).toBe(await rowOf(one));
    expect(await night()).toBe(0);
  });

  it("is what a person says it is: joined, separated, and not joined again at night", async () => {
    const one = await say(ANA);
    const other = await say({ ...ANA, email: "ana@guest.booking.com", phone: "123" });
    const [a, b] = [await personOf(one), await personOf(other)];
    expect(a).not.toBe(b);
    expect(await guests((g) => g.maybeSame(a))).toEqual([{ one: a, other: b, by: "name" }]);
    expect(await guests((g) => g.pile())).toHaveLength(1);

    await guests((g) => g.join(b, a));
    expect(await personOf(one)).toBe(b);
    expect(await personOf(other)).toBe(b);
    expect(await guests((g) => g.maybeSame(b))).toEqual([]);

    const third = await say(ANA);
    expect(await personOf(third)).toBe(b);
    // the row that stood for the person leaves: the others stay together
    const left = await guests((g) => g.separate(b, [b], null, book.now));
    expect(left).toBe(b);
    expect(await personOf(other)).toBe(b);
    expect(await personOf(third)).toBe(a);
    expect(await personOf(one)).toBe(a);
    expect(await guests((g) => g.maybeSame(a))).toEqual([]);
    expect(await guests((g) => g.pile())).toEqual([]);

    // the same address now, and still not one person: somebody said so
    await run((tx) =>
      tx.execute(
        sql`update guest set email_enc = (select email_enc from guest where id = ${a}), email_key = (select email_key from guest where id = ${a}) where id = ${b}`,
      ),
    );
    expect(await night()).toBe(0);
    // until somebody says otherwise
    await guests((g) => g.join(a, b));
    expect(await personOf(other)).toBe(a);
    expect(await run((tx) => rawRows(tx, sql`select 1 from guest_apart`))).toEqual([]);
  });

  it("can be taken back a moment later, with nothing said about anybody", async () => {
    const one = await say(ANA);
    const other = await say({ ...ANA, email: "ana@guest.booking.com", phone: "123" });
    const again = await say({ ...ANA, email: "ana@guest.booking.com", phone: "123" });
    const [a, b] = [await personOf(one), await personOf(other)];
    await guests((g) => g.bar(a, { why: "Smoked in bed", by: null, at: book.now }));
    const theirs = (await guests((g) => g.rowsOfPerson(b))).map((g) => g.id);
    expect(theirs).toHaveLength(2);
    await guests((g) => g.join(a, b));
    expect(await guests((g) => g.undoJoin(a, theirs))).toBe(b);
    expect(await personOf(again)).toBe(b);
    // nobody is barred for having been taken for somebody else, and the question is open again
    expect(await guests((g) => g.barring(b))).toBeNull();
    expect(await guests((g) => g.maybeSame(a))).toEqual([{ one: a, other: b, by: "name" }]);

    await guests((g) => g.keepApart(b, a, null, book.now));
    expect(await guests((g) => g.maybeSame(a))).toEqual([]);
    await guests((g) => g.askAgain(a, b));
    expect(await guests((g) => g.maybeSame(a))).toHaveLength(1);
  });

  it("keeps what was said about both with both", async () => {
    const [one, two] = [await say(ANA), await say(ANA)];
    const person = await personOf(one);
    await guests((g) => g.bar(person, { why: "Smoked in bed", by: null, at: book.now }));
    await guests((g) => g.wantNoNews(person, book.now));
    const row = await rowOf(two);
    await guests((g) => g.separate(person, [row], null, book.now));
    for (const p of [person, row])
      expect(await guests((g) => g.barring(p))).toMatchObject({ why: "Smoked in bed" });
    expect(
      await run((tx) => rawRows(tx, sql`select 1 from guest where no_news_at is null`)),
    ).toEqual([]);
    // one of them is welcome again, the other is not
    await guests((g) => g.welcomeBack(row));
    expect(await guests((g) => g.barring(row))).toBeNull();
    expect(await guests((g) => g.barring(person))).not.toBeNull();
    // the only row of somebody cannot leave them
    expect(await guests((g) => g.separate(row, [row], null, book.now))).toBeNull();
  });

  it("says again what was said about somebody, word for word, when it is taken back", async () => {
    const colleague = Id.next();
    await withoutTenant(book.handle.db, (tx) =>
      tx.insert(s.user).values({ id: colleague, email: `${colleague}@example.com`, name: "Rui" }),
    );
    const [one, two] = [await say(ANA), await say(ANA)];
    const person = await personOf(one);
    await guests((g) => g.bar(person, { why: "Party", by: colleague, at: book.now }));
    const before = await guests((g) => g.barredRows(person));
    expect(before).toHaveLength(1);
    const said = await guests((g) => g.barring(person));

    await guests((g) => g.bar(person, { why: "Party, twice", by: null, at: book.now }));
    expect(await guests((g) => g.barring(person))).toMatchObject({ why: "Party, twice" });
    await guests((g) => g.barAgain(person, before));
    expect(await guests((g) => g.barring(person))).toEqual(said);

    await guests((g) => g.welcomeBack(person));
    expect(await guests((g) => g.barring(person))).toBeNull();
    await guests((g) => g.barAgain(person, before));
    expect(await guests((g) => g.barring(person))).toEqual(said);
    // what was said about somebody is said about nobody else
    const other = await personOf(await say({ name: "Rui", surname: "Costa" }));
    await guests((g) => g.barAgain(other, before));
    expect(await guests((g) => g.barring(other))).toBeNull();
    expect(await personOf(two)).toBe(person);
  });

  it("changes the reason where it stands, also after two guests became one", async () => {
    const [one, two] = [await say(ANA), await say({ ...ANA, email: "ana@work.pt", phone: "" })];
    const [first, second] = [await personOf(one), await personOf(two)];
    await guests((g) => g.bar(second, { why: "Party", by: null, at: book.now }));
    await guests((g) => g.join(first, second));
    await guests((g) => g.bar(first, { why: "Fire", by: null, at: "2026-12-30T10:00:00Z" }));
    expect(await guests((g) => g.barring(first))).toMatchObject({
      ...{ why: "Fire", since: "2026-12-28T10:00:00.000Z" },
    });
    expect(await guests((g) => g.barredRows(first))).toHaveLength(1);
  });

  it("finds who is not wanted back under every name and contact they booked with", async () => {
    const first = await say(ANA);
    await say({ ...ANA, email: "ana@work.pt" }, { ota: "Expedia" });
    const person = await personOf(first);
    expect(await guests((g) => g.notWanted(ANA))).toBeNull();
    await guests((g) => g.bar(person, { why: "Party", by: null, at: book.now }));
    const by = (booker: Customer) => guests(async (g) => (await g.notWanted(booker))?.by ?? null);
    expect(await by({ name: "A.", surname: "Silva", email: "ANA@work.pt" })).toBe("guest");
    expect(await by({ name: "Rui", surname: "Costa", phone: "00351911222333" })).toBe("phone");
    expect(await by({ name: "Ana", surname: "Silva" })).toBe("name");
    expect(await by({ name: "Ana", surname: "Silva", country: "BR" })).toBeNull();
  });

  it("says who a guest is here, and whether they are welcome", async () => {
    const [ana, twin] = [await say(ANA), await say({ name: "Ana", surname: "Silva" })];
    const person = await personOf(ana);
    const standing = async (booking: string) =>
      guests(async (g) => g.standing(await rowOf(booking)));
    expect(await standing(ana)).toEqual({ person, erasedAt: null, unwanted: null });
    await guests((g) => g.bar(person, { why: "Party", by: null, at: book.now }));
    const barred = {
      ...{ person, name: "Ana Silva", why: "Party", saidBy: null },
      since: "2026-12-28T10:00:00.000Z",
    };
    expect((await standing(ana))?.unwanted).toEqual({ ...barred, by: "guest" });
    expect(await standing(twin)).toEqual({
      ...{ person: await personOf(twin), erasedAt: null },
      unwanted: { ...barred, by: "name" },
    });
    await run(async (tx) => {
      const them = await personOf(twin);
      await forgetGuests({ tx, orgId: book.org, crypto: book.crypto }, [them], book.now);
    });
    expect(await standing(twin)).toMatchObject({ erasedAt: barred.since, unwanted: null });
    expect(await guests((g) => g.standing(Id.next()))).toBeNull();
  });

  it("calls a guest what the stay calls them, however they wrote their name before", async () => {
    const [first, second] = [await say(ANA), await say({ ...ANA, name: "ANA", surname: "SILVA" })];
    const nameless = await say({ ...ANA, name: "", surname: "" });
    const person = await personOf(first);
    expect([await personOf(second), await personOf(nameless)]).toEqual([person, person]);
    await guests((g) => g.bar(person, { why: "Party", by: null, at: book.now }));
    const called = async (booking: string) =>
      (await guests(async (g) => g.standing(await rowOf(booking))))?.unwanted?.name;
    expect(await called(first)).toBe("Ana Silva");
    expect(await called(second)).toBe("ANA SILVA");
    expect(await called(nameless)).toBe("ANA SILVA");
  });

  it("asks two who share an address each for themselves, once somebody told them apart", async () => {
    const later = { from: "2027-03-01", to: "2027-03-04" };
    const rui = { ...ANA, name: "Rui" };
    const [ana, his] = [await say(ANA), await say(rui, later)];
    const [one, other] = [await personOf(ana), await personOf(his)];
    expect(one).not.toBe(other);
    await guests((g) => g.bar(one, { why: "Party", by: null, at: book.now }));
    const coming = () =>
      guests(async (g) => g.barredToCome(book.now, await g.barred())).then((stays) =>
        stays.map((x) => [x.bookingId, x.by]),
      );
    const likeAna = async (booker: Customer) =>
      guests(async (g) => (await g.notWanted(booker))?.by ?? null);
    expect(await coming()).toEqual([[his, "email"]]);
    expect(await likeAna(rui)).toBe("email");
    await guests((g) => g.keepApart(one, other, null, book.now));
    expect(await coming()).toEqual([]);
    expect(await likeAna(rui)).toBeNull();
    expect((await guests(async (g) => g.standing(await rowOf(his))))?.unwanted).toBeNull();
    // she answers for herself, whoever else is known under that address
    expect(await likeAna(ANA)).toBe("guest");
  });
});

describe("what was written about a guest (spec 08 §8.12)", () => {
  it("is read across their stays, what is about them before what is about a stay", async () => {
    const first = await say(ANA);
    const again = await say(ANA, { ota: "Expedia", from: "2026-11-02", to: "2026-11-05" });
    const other = await say({ name: "Rui", surname: "Costa" });
    const person = await personOf(first);
    const row = await rowOf(again);
    const user = Id.next();
    const threads = [Id.next(), Id.next()];
    await run(async (tx) => {
      const note = (subjectType: string, subjectId: string, body: string, at: string) => ({
        ...{ id: Id.next(), orgId: book.org, subjectType, subjectId, body, createdAt: at },
      });
      await tx
        .insert(s.note)
        .values([
          { ...note("guest", row, "Allergic to feathers", "2026-11-03T09:00:00Z"), authorId: user },
          note("booking", first, "Late last time", "2026-12-01T09:00:00Z"),
          note("booking", other, "Not theirs", "2026-12-02T09:00:00Z"),
        ]);
      const review = (bookingId: string, rating: number, at: string) => ({
        ...{ id: Id.next(), orgId: book.org, propertyId: book.property, bookingId, rating },
        ...{ ota: "booking_com", providerReviewId: `rev-${bookingId}`, body: `Rated ${rating}` },
        ...{ insertedAt: at, receivedAt: at },
      });
      const mine = review(first, 9, "2026-10-08T09:00:00Z");
      await tx
        .insert(s.review)
        .values([mine, review(again, 6, "2026-11-08T09:00:00Z"), review(other, 2, book.now)]);
      await tx.insert(s.reviewResponse).values({
        ...{ id: Id.next(), orgId: book.org, reviewId: mine.id, body: "Come back soon" },
      });
      for (const [i, id] of threads.entries())
        await tx.insert(s.messageThread).values({
          ...{ id, orgId: book.org, propertyId: book.property, provider: "booking_com" },
          ...{ providerThreadId: id, kind: "booking", state: i === 0 ? "open" : "closed" },
          ...(i === 0 ? { bookingId: first, guestId: person } : { bookingId: other }),
          ...{ lastMessageAt: "2026-10-03T08:00:00Z", unreadCount: i === 0 ? 2 : 0 },
        });
    });
    await withoutTenant(book.handle.db, (tx) =>
      tx.insert(s.user).values({ id: user, email: `${user}@example.com`, name: "Marta Reis" }),
    );
    const story = await run(async (tx) => {
      const of = new GuestStory(tx, person);
      return { notes: await of.notes(), reviews: await of.reviews(), talks: await of.talks() };
    });
    const loft = { propertyTitle: "Loft" };
    expect(story.notes).toMatchObject([
      { guestId: row, text: "Allergic to feathers", author: "Marta Reis", stay: null },
      {
        ...{ guestId: null, text: "Late last time", author: null },
        stay: { ...loft, bookingId: first, arrivalDate: "2026-10-04" },
      },
    ]);
    expect(story.reviews).toMatchObject([
      { rating: 6, answer: null, stay: { ...loft, bookingId: again } },
      { rating: 9, answer: "Come back soon", at: "2026-10-08T09:00:00.000Z" },
    ]);
    expect(story.talks).toEqual([
      {
        ...{ threadId: threads[0], provider: "booking_com", propertyTitle: "Loft" },
        ...{ lastAt: "2026-10-03T08:00:00.000Z", open: true, unread: 2 },
      },
    ]);
  });

  it("knows when they said yes to news and when no", async () => {
    const booking = await say(ANA);
    const person = await personOf(booking);
    const news = () => guests((g) => g.news(person));
    expect(await news()).toEqual({ agreedOn: null, refusedOn: null });
    await guests((g) => g.wantsNews(booking, "2026-10-01T10:00:00Z"));
    await guests((g) => g.wantNoNews(person, book.now));
    expect(await news()).toEqual({
      ...{ agreedOn: "2026-10-01T10:00:00.000Z", refusedOn: "2026-12-28T10:00:00.000Z" },
    });
  });
});

describe("the guest list (spec 08 §8.12)", () => {
  /** A thousand combinations of what a stay can be, spread over a few people. */
  const lot = (seed: number) => {
    let x = seed;
    return (of: number) => {
      x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((x / 2_147_483_648) * of);
    };
  };

  it("counts in the database what core counts from the stays", async () => {
    const pick = lot(7);
    const people = Array.from({ length: 12 }, (_, i) => ({
      ...{ name: `Guest${"abcdefghijkl"[i]!}`, surname: `Name${"abcdefghijkl"[i]!}` },
      ...(i % 3 === 0
        ? {}
        : { email: `g${String(i)}@${i % 3 === 1 ? "home.pt" : "guest.booking.com"}` }),
    }));
    for (let i = 0; i < 60; i += 1) {
      const month = String(1 + pick(12)).padStart(2, "0");
      const year = pick(2) === 0 ? "2026" : "2027";
      const booking = await say(people[pick(people.length)]!, {
        ota: ["Booking.com", "Direct", "AirBNB", "staff"][pick(4)]!,
        ...{
          from: `${year}-${month}-03`,
          to: `${year}-${month}-${String(4 + pick(9)).padStart(2, "0")}`,
        },
        status: pick(5) === 0 ? "cancelled" : "new",
      });
      await run(async (tx) => {
        await tx.execute(
          sql`update booking set created_at = ${`2026-${String(1 + pick(12)).padStart(2, "0")}-15T12:00:00Z`} where id = ${booking}`,
        );
        const [room] = await rawRows<{ id: string }>(
          tx,
          sql`select id from booking_room where booking_id = ${booking}`,
        );
        if (pick(6) === 0)
          await tx.insert(s.stayState).values({
            ...{ bookingRoomId: room!.id, orgId: book.org, bookingId: booking, state: "no_show" },
          });
        if (pick(6) === 0)
          await tx.insert(s.note).values({
            ...{ id: Id.next(), orgId: book.org, subjectType: "booking", subjectId: booking },
            ...{ body: "Late last time", pinned: pick(2) === 0 },
          });
        if (pick(4) === 0)
          await tx.execute(
            sql`update guest set news_at = ${book.now} where id = (select guest_id from booking where id = ${booking})`,
          );
      });
    }
    const { rows, counts, matching } = await see();
    expect(matching).toBe(rows.length);
    const wanted: Record<GuestCut, (g: (typeof rows)[number]) => boolean> = {
      all: () => true,
      returning: (g) => g.figures.stays > 1,
      news: (g) => g.news,
      noted: (g) => g.note !== null,
      barred: (g) => g.barred,
      winBack: (g) => g.news && g.figures.channels.some((c) => c !== "direct"),
    };
    for (const pill of GUEST_LISTS) {
      const page = await see({ pill });
      const mine = rows.filter(wanted[pill]).map((g) => g.id);
      expect([pill, page.rows.map((g) => g.id)]).toEqual([pill, mine]);
      expect([pill, page.matching, counts[pill]]).toEqual([pill, mine.length, mine.length]);
    }
    expect(counts.returning).toBeGreaterThan(3);
    expect(counts.news).toBeGreaterThan(0);
    expect(counts.directAfterChannel).toBe(rows.filter((g) => g.figures.directAfterChannel).length);
    expect(counts.directAfterChannel).toBeGreaterThan(0);
    expect(counts.winBack).toBeGreaterThan(0);
    const by = async (order: "stays" | "nights") =>
      (await see({ order })).rows.map((g) => g.figures[order]);
    for (const order of ["stays", "nights"] as const) {
      const sorted = await by(order);
      expect(sorted).toEqual([...sorted].sort((a, b) => b - a));
    }
    const pages = [await see({ limit: 5 }), await see({ limit: 5, offset: 5 })];
    expect(pages.flatMap((p) => p.rows.map((g) => g.id))).toEqual(
      rows.slice(0, 10).map((g) => g.id),
    );
    // a file holds the whole of what the filter shows, with the best way to reach everybody in it
    const returning = await see({ pill: "returning" });
    const all = { pill: "returning", order: "latest", today: book.today } as const;
    expect(await book.guests((g) => g.all(all))).toEqual(returning.rows);
    const ids = returning.rows.map((g) => g.id);
    const contacts = await book.guests((g) => g.contacts(ids));
    expect([...contacts.keys()].sort(byText)).toEqual([...ids].sort(byText));
    for (const g of returning.rows)
      expect(contacts.get(g.id)!.email !== null).toBe(
        (await book.guests((x) => x.rowsOfPerson(g.id))).some((r) => r.email !== null),
      );
  });

  it("a stay is worth what its own page says it costs, with the bill of today", async () => {
    const bills = [
      { status: "new", room: 0, extras: 0 },
      { status: "new", room: 24_000, extras: 3_000 },
      { status: "new", room: 10_000, extras: 500 },
      { status: "cancelled", room: 5_000, extras: 8_000 },
    ] as const;
    for (const [i, { status, room, extras }] of bills.entries()) {
      const bookingId = await say({ name: "Ana", surname: `Bill${"abcd"[i]!}` }, { status });
      await run(async (tx) => {
        const folioId = Id.next();
        const common = { orgId: book.org, currency: "EUR" };
        await tx
          .insert(s.folio)
          .values({ id: folioId, ...common, propertyId: book.property, bookingId });
        for (const [kind, amountMinor] of [
          ["room", room],
          ["extra", extras],
        ] as const)
          await tx.insert(s.folioLine).values({
            ...{ id: Id.next(), orgId: book.org, folioId, kind, description: kind, amountMinor },
            date: "2026-10-04",
          });
      });
      const total = stayTotalMinor({
        ...{ status: status === "new" ? "confirmed" : status, totalMinor: 20_000 },
        ...{ roomChargesMinor: room, otherChargesMinor: extras },
      });
      const person = await personOf(bookingId);
      const copy = await book.desk((desk) => guestCopy(desk, person));
      expect(copy!.stays[0]!.price).toBe(Money.of(total, "EUR").toDecimalString());
      const [row] = await guests((g) => g.of([person], book.today));
      expect(row!.figures.value).toEqual(
        status === "cancelled" ? [] : [{ currency: "EUR", amountMinor: total }],
      );
    }
  });

  it("finds a guest by what somebody remembers of them", async () => {
    await say({ ...ANA, name: "Ana María", surname: "Müller-Ortiz" });
    await say({ name: "Anatol", surname: "Costa", email: "anatol@costa.pt" }, { id: "cx-anatol" });
    const [ana, anatol] = ["Ana María Müller-Ortiz", "Anatol Costa"];
    const find = async (q: string, contacts = false) =>
      (await see({ q, contacts })).rows.map((g) => g.name).sort(byText);
    expect(await find("ana")).toEqual([ana, anatol]);
    expect(await find("muller ana")).toEqual([ana]);
    expect(await find("m maria")).toEqual([ana]);
    expect(await find("ORTIZ")).toEqual([ana]);
    expect(await find("ana x")).toEqual([]);
    expect(await find("rcx-anatol")).toEqual([anatol]);
    expect(await find("%")).toEqual([]);
    // somebody who knows the whole address or number learns nothing new
    expect(await find("ANATOL@costa.pt")).toEqual([anatol]);
    expect(await find("911 222 333")).toEqual([ana]);
    // a part of one would let anybody spell it out
    expect(await find("911 222")).toEqual([]);
    expect(await find("@costa.p")).toEqual([]);
    expect(await find("911 222", true)).toEqual([ana]);
    expect(await find("@costa.p", true)).toEqual([anatol]);
    expect(await find("costa.pt@", true)).toEqual([]);
  });

  it("finds everybody from a country, by what the reader calls it", async () => {
    await say(ANA);
    await say({ name: "Portia", surname: "Lund", country: "SE" });
    await say({ name: "Rui", surname: "Costa" });
    const find = async (q: string, country?: (code: string) => boolean) =>
      (await see({ q, ...(country ? { country } : {}) })).rows.map((g) => g.name).sort(byText);
    expect(await find("port")).toEqual(["Portia Lund"]);
    expect(await find("port", (code) => code === "PT")).toEqual(["Ana Silva", "Portia Lund"]);
    expect(await find("suède", (code) => code === "SE")).toEqual(["Portia Lund"]);
  });

  it("suggests whoever booked last first", async () => {
    for (const surname of ["Alves", "Braga", "Costa"]) await say({ name: "Ana", surname });
    await say({ name: "Ana", surname: "Alves", email: "ana@alves.pt" });
    await say({ name: "Ana", surname: "Alves", email: "ana@alves.pt" }, { ota: "Direct" });
    const suggest = (limit: number) =>
      guests(async (g) =>
        (await g.search("ana", { today: book.today, limit, contacts: false })).map((r) => [
          r.name,
          r.figures.stays,
        ]),
      );
    expect(await suggest(3)).toEqual([
      ["Ana Alves", 2],
      ["Ana Costa", 1],
      ["Ana Braga", 1],
    ]);
    expect(await suggest(1)).toEqual([["Ana Alves", 2]]);
  });
});

describe("a stay somebody here booked for a guest they picked", () => {
  const RUI: Customer = { name: "Rui", surname: "Costa", email: "rui@costa.pt" };
  const give = (booking: string, person: string) =>
    guests((g) => g.bookedFor(booking, person)).then(() => personOf(booking));

  it("is theirs, whatever was typed about them", async () => {
    const [ana, rui] = [await say(ANA), await say(RUI)];
    const [her, him] = [await personOf(ana), await personOf(rui)];
    // the address on the form is her brother's, so the stay was taken for his
    const typed = await say(RUI, { ota: "Direct" });
    expect(await personOf(typed)).toBe(him);
    expect(await give(typed, her)).toBe(her);
    expect(await personOf(rui)).toBe(him);
    expect(await bookedAs(typed)).toMatchObject({ name: "Rui", email: "rui@costa.pt" });
    // nothing to do is nothing done
    expect(await give(ana, her)).toBe(her);
  });

  it("takes nobody along who booked something else", async () => {
    const [ana, rui] = [await say(ANA), await say(RUI)];
    const [her, him] = [await personOf(ana), await personOf(rui)];
    const again = await say(RUI, { ota: "Expedia" });
    // his first booking is the one his others stand behind
    expect(await give(rui, her)).toBe(him);
    expect(await personOf(again)).toBe(him);
    // a row from before every booking had one of its own answers for two of them
    const [one, two] = [await say({ name: "Eva", surname: "Lund" }), await say(ANA)];
    const shared = await rowOf(one);
    await run((tx) => tx.execute(sql`update booking set guest_id = ${shared} where id = ${two}`));
    expect(await give(two, her)).toBe(shared);
    expect(await personOf(one)).toBe(shared);
  });
});

describe("the reservations of somebody (spec 08 §8.1)", () => {
  /** The stays of the tests before are still there; nobody is named on them any more. */
  beforeEach(() => run((tx) => tx.execute(sql`update booking_room set guest_names = '[]'::jsonb`)));
  const list = (f: ReservationFilters) =>
    run(async (tx) => {
      const repo = new DrizzleReservationRepository(tx, book.org, book.crypto);
      const { rows, total } = await repo.list(f, book.today);
      expect([f.q, await repo.count(f, book.today)]).toEqual([f.q, total]);
      return rows.map((r) => r.guestFullName).sort(byText);
    });

  it("are found by the whole name, under every name they booked with", async () => {
    await say(ANA);
    await say({ ...ANA, name: "Ana Maria" }, { ota: "Expedia" });
    await say({ name: "Rui", surname: "Costa" });
    const hers = ["Ana Maria Silva", "Ana Silva"];
    expect(await list({ q: "ana silva" })).toEqual(hers);
    expect(await list({ q: "Silva Maria" })).toEqual(hers);
    expect(await list({ q: "rui c" })).toEqual(["Rui Costa"]);
    expect(await list({ q: "rui silva" })).toEqual([]);
    expect(await list({ q: "ana.silva@gmail.com" })).toEqual(hers);
    expect(await list({ q: "ana.silva" })).toEqual(hers);
  });

  it("are found by who comes along, and by a part of the code", async () => {
    const [room] = book.revision(ANA).rooms;
    const party = { ...room!, guests: [...room!.guests, { name: "Zoë", surname: "Quill" }] };
    await say(ANA, { id: "cx-party_7", more: { rooms: [party] } });
    await say({ name: "Rui", surname: "Costa" }, { id: "cx-partyx7" });
    expect(await list({ q: "zoë quill" })).toEqual(["Ana Silva"]);
    expect(await list({ q: "party" })).toEqual(["Ana Silva", "Rui Costa"]);
    // what stands for "anything" in a pattern is a sign like any other here
    expect(await list({ q: "party_7" })).toEqual(["Ana Silva"]);
    expect(await list({ q: "party%7" })).toEqual([]);
  });

  it("are read without opening every name twice", async () => {
    const [ana] = [await say(ANA), await say({ name: "Rui", surname: "Costa" })];
    expect(await list({ q: "whoever", people: [await personOf(ana)] })).toEqual(["Ana Silva"]);
    expect(await list({ q: "whoever", people: [] })).toEqual([]);
  });
});
