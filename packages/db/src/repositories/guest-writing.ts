import {
  customerIn,
  GUEST_KEYS_VERSION,
  guestKeys,
  Id,
  isLentAddress,
  isLentNumber,
  likeness,
  mailbox,
  nameWords,
  phoneEnd,
  recognise,
  sameName,
  type Booker,
  type BookingRevisionPayload,
  type Crypto,
  type KnownGuest,
} from "@pms/core";
import { eq, sql, type SQL } from "drizzle-orm";
import * as s from "../schema/index.js";
import { rawRows, uuids, type Tx } from "../tenant.js";

/**
 * Who booked (spec 03 §3.5a). Every booking has a guest row of its own, that says who booked and how
 * they can be reached about this stay. Rows of one person point at the row that stands for them:
 * that is all a join is, so it can be taken back stay by stay.
 */
export interface GuestDesk {
  tx: Tx;
  orgId: string;
  crypto: Crypto;
}

type Customer = BookingRevisionPayload["customer"];
/** Who booked, without where they live: that stands on the booking. */
type Who = Pick<Customer, "name" | "surname" | "email" | "phone" | "country" | "language">;

/** The person a row belongs to, named by the row that stands for them. For `guest g`. */
export const PERSON = sql`coalesce(g.same_as, g.id)`;

/** The ids of all rows of the person whose row `id` is one. */
export const rowsOfPersonSql = (id: SQL): SQL =>
  sql`select unnest(array[coalesce(x.same_as, x.id)] || array(select y.id from guest y where y.same_as = coalesce(x.same_as, x.id)))
      from guest x where x.id = ${id}`;

/** A guest row, opened. */
export interface OpenGuest extends KnownGuest {
  id: string;
  person: string;
  email: string | null;
  phone: string | null;
  country: string | null;
  language: string | null;
  emailLent: boolean;
  phoneLent: boolean;
  erased: boolean;
  createdAt: string;
}

/** The rows of `guest g` that `which` names, with what is sealed in them opened. */
export async function openGuests(
  { tx, crypto }: Pick<GuestDesk, "tx" | "crypto">,
  which: SQL,
): Promise<OpenGuest[]> {
  const rows = await rawRows<OpenGuest>(
    tx,
    sql`select g.id, ${PERSON} as person, g.name_enc as name, g.surname_enc as surname, g.email_enc as email, g.phone_enc as phone,
          g.country, g.language, g.email_lent as "emailLent", g.phone_lent as "phoneLent", g.erased_at is not null as erased,
          to_char(g.created_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "createdAt"
        from guest g where ${which}`,
  );
  const opened: OpenGuest[] = [];
  for (const r of rows)
    opened.push({
      ...r,
      name: await crypto.open(r.name),
      surname: await crypto.open(r.surname),
      email: r.email === null ? null : await crypto.open(r.email),
      phone: r.phone === null ? null : await crypto.open(r.phone),
    });
  return opened;
}

const words = (who: Pick<Who, "name" | "surname">): string[] => nameWords(who.name, who.surname);

/** The columns that say who somebody is, sealed, with the marks that find them. */
export async function sealedGuest(
  { orgId, crypto }: Pick<GuestDesk, "orgId" | "crypto">,
  who: Who,
  otaName: string | null,
) {
  const keys = guestKeys(crypto, orgId, who);
  return {
    nameEnc: await crypto.seal(who.name),
    surnameEnc: await crypto.seal(who.surname),
    emailEnc: who.email ? await crypto.seal(who.email) : null,
    phoneEnc: who.phone ? await crypto.seal(who.phone) : null,
    country: who.country ?? null,
    language: who.language ?? null,
    emailKey: keys.email,
    phoneKey: keys.phone,
    nameKey: keys.name,
    keysVersion: GUEST_KEYS_VERSION,
    emailLent: who.email ? isLentAddress(who.email) : false,
    phoneLent: who.phone ? isLentNumber(otaName) : false,
  };
}

/** The persons somebody said are not this one, whichever of their rows was meant. */
export async function apartFrom(tx: Tx, person: string): Promise<Set<string>> {
  const rows = await rawRows<{ person: string }>(
    tx,
    sql`select distinct ${PERSON} as person
        from (select m.id from guest m where m.id = ${person} or m.same_as = ${person}) mine
        join guest_apart a on a.guest_id = mine.id or a.other_id = mine.id
        join guest g on g.id = case when a.guest_id = mine.id then a.other_id else a.guest_id end`,
  );
  return new Set(rows.map((r) => r.person));
}

/** Somebody with one address can have booked for half a town: the latest are enough to look at. */
const LATEST = 50;

/** The guest on file who books here under the same address or number, if it is them (GST-1). */
export async function knownGuest(
  desk: GuestDesk,
  who: Booker,
  me?: string,
): Promise<OpenGuest | null> {
  const { email, phone } = guestKeys(desk.crypto, desk.orgId, who);
  if (!email && !phone) return null;
  const apart = me ? await apartFrom(desk.tx, me) : new Set<string>();
  const alike = await openGuests(
    desk,
    sql`(g.email_key = ${email} or g.phone_key = ${phone}) and g.erased_at is null and ${PERSON} is distinct from ${me ?? null}::uuid
        order by g.created_at desc, g.id desc limit ${LATEST}`,
  );
  return recognise(
    who,
    alike.filter((g) => !apart.has(g.person)),
  );
}

interface Place {
  propertyId: string;
  otaName: string | null;
}

/** Whether this person is one we still know: nobody is joined to somebody who was forgotten. */
export const onFile = (person: string): SQL =>
  sql`exists (select 1 from guest known where known.id = ${person} and known.erased_at is null)`;

/** The same for somebody who is being forgotten right now: whoever books then waits, and is new. */
const stillOnFile = async (tx: Tx, guest: OpenGuest | null): Promise<OpenGuest | null> =>
  guest &&
  (await exists(
    tx,
    sql`select 1 from guest where id = ${guest.person} and erased_at is null for key share`,
  ))
    ? guest
    : null;

/** A row for one booking, joined to the guest it is by all we know. */
export async function insertGuest(
  desk: GuestDesk,
  who: Who,
  at: Place,
  person?: string,
): Promise<string> {
  const back = person ? null : await stillOnFile(desk.tx, await knownGuest(desk, who));
  const id = Id.next();
  await desk.tx.insert(s.guest).values({
    id,
    orgId: desk.orgId,
    propertyId: at.propertyId,
    ...(await sealedGuest(desk, who, at.otaName)),
    // somebody who comes back and does not say it again is still from there, and reads that language
    country: who.country ?? back?.country ?? null,
    language: who.language ?? back?.language ?? null,
    sameAs: person ?? back?.person ?? null,
  });
  return id;
}

/** What is said now, on top of what was said before: what a revision leaves out is not taken back. */
function saidSoFar(was: OpenGuest, now: Customer): Who {
  const named = now.name || now.surname;
  const [email, phone] = [now.email ?? was.email, now.phone ?? was.phone];
  const [country, language] = [now.country ?? was.country, now.language ?? was.language];
  return {
    name: named ? now.name : was.name,
    surname: named ? now.surname : was.surname,
    ...(email ? { email } : {}),
    ...(phone ? { phone } : {}),
    ...(country ? { country } : {}),
    ...(language ? { language } : {}),
  };
}

const asBefore = (was: OpenGuest, now: Who): boolean =>
  was.name === now.name &&
  was.surname === now.surname &&
  (["email", "phone", "country", "language"] as const).every((k) => was[k] === (now[k] ?? null));

const exists = async (tx: Tx, which: SQL): Promise<boolean> =>
  (await rawRows(tx, sql`${which} limit 1`)).length > 0;

/**
 * Who booked, written with every word on a booking. The row of the booking follows what the channel
 * says; another name is another guest and gets another row. Once a guest was forgotten, a late word
 * on a stay that is over brings nobody back (GST-6).
 */
export async function writeGuest(
  desk: GuestDesk,
  booking: { id: string; guestId: string | null; isOver: () => Promise<boolean> },
  said: Place & { customer: Customer },
): Promise<{ id: string; forgotten: boolean }> {
  const { tx } = desk;
  const { customer } = said;
  const [was] = booking.guestId ? await openGuests(desk, sql`g.id = ${booking.guestId}`) : [];
  if (was?.erased && (await booking.isOver())) return { id: was.id, forgotten: true };
  if (was && !was.erased && sameName(words(was), words(customer))) {
    const now = saidSoFar(was, customer);
    if (asBefore(was, now)) return { id: was.id, forgotten: false };
    // rows from before there were keys can stand for several bookings, until the night job has been there
    if (
      !(await exists(
        tx,
        sql`select 1 from booking where guest_id = ${was.id} and id <> ${booking.id}`,
      ))
    ) {
      const alone =
        was.person === was.id &&
        !(await exists(tx, sql`select 1 from guest where same_as = ${was.id}`));
      const back = alone ? await stillOnFile(tx, await knownGuest(desk, now, was.id)) : null;
      await tx
        .update(s.guest)
        .set({
          ...(await sealedGuest(desk, now, said.otaName)),
          ...(back ? { sameAs: back.person } : {}),
        })
        .where(eq(s.guest.id, was.id));
      return { id: was.id, forgotten: false };
    }
    return { id: await insertGuest(desk, now, said, was.person), forgotten: false };
  }
  return { id: await insertGuest(desk, customer, said), forgotten: false };
}

export async function wasForgotten(tx: Tx, guestId: string | null): Promise<boolean> {
  return (
    guestId !== null &&
    (await exists(tx, sql`select 1 from guest where id = ${guestId} and erased_at is not null`))
  );
}

/** The conversation about a booking is one with whoever booked it. */
export async function conversationsFollow(tx: Tx, bookingIds: readonly string[]): Promise<void> {
  if (bookingIds.length === 0) return;
  await tx.execute(
    sql`update message_thread t set guest_id = b.guest_id from booking b
        where b.id = t.booking_id and t.booking_id = any(${uuids(bookingIds)}) and t.guest_id is distinct from b.guest_id`,
  );
}

/**
 * Rows from before there were keys made like the ones written today: at most `limit`, and how many they were.
 * They get their marks, and one that stood for several bookings keeps the first; the others get a row
 * each, with what their own message says of the guest. Until then everybody without an address who
 * shared a surname was one guest.
 */
export async function renewGuests(desk: GuestDesk, limit: number): Promise<number> {
  const { tx, orgId, crypto } = desk;
  const old = await rawRows<{ id: string }>(
    tx,
    sql`select id from guest where keys_version < ${GUEST_KEYS_VERSION} order by id limit ${limit} for update skip locked`,
  );
  if (old.length === 0) return 0;
  const guests = await openGuests(desk, sql`g.id = any(${uuids(old.map((g) => g.id))})`);
  const stays = await rawRows<Place & { id: string; guestId: string }>(
    tx,
    sql`select b.id, b.guest_id as "guestId", b.property_id as "propertyId", b.ota_name as "otaName" from booking b
        where b.guest_id = any(${uuids(old.map((g) => g.id))}) order by b.created_at, b.id`,
  );
  const of = new Map<string, typeof stays>();
  for (const stay of stays) of.set(stay.guestId, [...(of.get(stay.guestId) ?? []), stay]);
  const marks = guests.map((g) => {
    const keys = guestKeys(crypto, orgId, g);
    return {
      id: g.id,
      ...{ email: keys.email, phone: keys.phone, name: keys.name },
      email_lent: g.email !== null && isLentAddress(g.email),
      phone_lent: g.phone !== null && isLentNumber(of.get(g.id)?.[0]?.otaName),
    };
  });
  await tx.execute(sql`
    update guest g set email_key = x.email, phone_key = x.phone, name_key = x.name, email_lent = x.email_lent, phone_lent = x.phone_lent,
      keys_version = ${GUEST_KEYS_VERSION}, dedupe_hash = null,
      news_at = (select max(h.updated_at) from booking b join booking_hold h on h.booking_id = b.id where b.guest_id = g.id and h.consent_marketing)
    from jsonb_to_recordset(${JSON.stringify(marks)}::jsonb) as x(id uuid, email text, phone text, name text, email_lent boolean, phone_lent boolean)
    where g.id = x.id`);
  const moved: string[] = [];
  for (const guest of guests)
    for (const stay of of.get(guest.id)?.slice(1) ?? []) {
      const who = (await saidWhenBooking(desk, stay.id)) ?? (await namedInRoom(tx, stay.id, guest));
      const id = await insertGuest(desk, who, stay);
      await tx.execute(sql`update booking set guest_id = ${id} where id = ${stay.id}`);
      moved.push(stay.id);
    }
  await conversationsFollow(tx, moved);
  return old.length;
}

/** The guest in the channel's own latest message on a booking; none for a booking made here. */
async function saidWhenBooking({ tx, crypto }: GuestDesk, bookingId: string): Promise<Who | null> {
  const [last] = await rawRows<{ message: string | null; before: unknown }>(
    tx,
    sql`select raw_sealed as message, raw_payload as before from booking_revision
        where booking_id = ${bookingId} and coalesce(raw_sealed, raw_payload::text) is not null order by inserted_at desc, system_id desc limit 1`,
  );
  if (!last) return null;
  return customerIn(last.message ? JSON.parse(await crypto.open(last.message)) : last.before);
}

/** Of a booking made here only the room remembers the name; the way to reach them was the same. */
async function namedInRoom(tx: Tx, bookingId: string, guest: OpenGuest): Promise<Who> {
  const [room] = await rawRows<{ guests: Array<{ name: string; surname: string }> | null }>(
    tx,
    sql`select guest_names as guests from booking_room where booking_id = ${bookingId} order by id limit 1`,
  );
  const first = room?.guests?.[0];
  const { name, surname } = first && (first.name || first.surname) ? first : guest;
  return saidSoFar(guest, { name, surname });
}

/** An agency books for everybody with one address: more rows than this are nobody's return. */
const ONE_ADDRESS_FOR_MANY = 200;

/**
 * Persons who are one by the address or number and the name (GST-1), and whom nobody has set apart:
 * two bookings that came in at the same moment did not know of each other. How many were joined.
 */
export async function joinAlike(desk: GuestDesk): Promise<number> {
  const { tx } = desk;
  const shared = (key: SQL): SQL =>
    sql`select ${key} as key from guest g where ${key} is not null and g.erased_at is null group by ${key}
        having min(${PERSON}::text) <> max(${PERSON}::text) and count(*) <= ${ONE_ADDRESS_FOR_MANY}`;
  const guests = await openGuests(
    desk,
    sql`g.id in (
          with shared as materialized (${shared(sql`g.email_key`)} union all ${shared(sql`g.phone_key`)})
          select m.id from guest m where m.erased_at is null and (m.email_key in (select key from shared) or m.phone_key in (select key from shared)))
        order by g.created_at, g.id`,
  );
  const groups = new Map<string, OpenGuest[]>();
  for (const guest of guests)
    for (const key of [mailbox(guest.email), phoneEnd(guest.phone)])
      if (key) groups.set(key, [...(groups.get(key) ?? []), guest]);
  // who stands for whom, as they are joined on the way
  const heads = new Map<string, string>();
  const headOf = (person: string): string => {
    const head = heads.get(person);
    return head ? headOf(head) : person;
  };
  for (const alike of groups.values())
    for (const [i, guest] of alike.entries())
      for (const earlier of alike.slice(0, i)) {
        const [one, other] = [headOf(earlier.person), headOf(guest.person)];
        if (one === other || likeness(earlier, guest) !== "guest") continue;
        if ((await apartFrom(tx, one)).has(other)) continue;
        await standFor(tx, one, other);
        heads.set(other, one);
      }
  return heads.size;
}

/** Everybody who was `other` is `one` from now on. */
export async function standFor(tx: Tx, one: string, other: string): Promise<void> {
  await holdRows(tx, [one, other]);
  await tx.execute(
    sql`update guest set same_as = ${one} where (id = ${other} or same_as = ${other}) and id <> ${one} and erased_at is null and ${onFile(one)}`,
  );
}

/** Two joins at once would leave a row that points at one that points on. */
export async function holdRows(tx: Tx, persons: readonly string[]): Promise<void> {
  await tx.execute(
    sql`select id from guest where id = any(${uuids(persons)}) or same_as = any(${uuids(persons)}) order by id for update`,
  );
}

/**
 * Guests nobody has anything of any more: no booking, no conversation, no note and no reason to keep
 * them away. A booking that went on to somebody else leaves one behind.
 */
export async function dropGuestsOfNothing({ tx }: Pick<GuestDesk, "tx">): Promise<number> {
  // everybody and everything that names them once, added up per guest
  const unused = await rawRows<{ id: string }>(
    tx,
    sql`select x.id from (
          select g.id, g.barred_at is not null as used from guest g
          union all select b.guest_id, true from booking b where b.guest_id is not null
          union all select t.guest_id, true from message_thread t where t.guest_id is not null
          union all select n.subject_id, true from note n where n.subject_type = 'guest') x
        group by x.id having not bool_or(x.used) limit 1000`,
  );
  if (unused.length === 0) return 0;
  const gone = (
    await rawRows<{ id: string }>(
      tx,
      sql`select id from guest where id = any(${uuids(unused.map((g) => g.id))}) order by id for update`,
    )
  ).map((g) => g.id);
  await leaveBehind(tx, gone);
  await tx.execute(sql`delete from guest where id = any(${uuids(gone)})`);
  return gone.length;
}

/** Where one of these rows stood for a person, the oldest of the others does so now. */
export async function leaveBehind(tx: Tx, going: readonly string[]): Promise<void> {
  const left = await rawRows<{ id: string; head: string }>(
    tx,
    sql`select id, same_as as head from guest where same_as = any(${uuids(going)}) and id <> all(${uuids(going)}) order by created_at, id`,
  );
  const heirs = new Map<string, string>();
  for (const { id, head } of left) if (!heirs.has(head)) heirs.set(head, id);
  for (const [head, heir] of heirs) {
    await tx.execute(sql`update guest set same_as = null where id = ${heir}`);
    await tx.execute(
      sql`update guest set same_as = ${heir} where same_as = ${head} and id <> all(${uuids(going)})`,
    );
  }
}
