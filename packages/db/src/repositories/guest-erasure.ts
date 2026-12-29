import {
  asKeptToday,
  channelTitle,
  GUEST_KEYS_VERSION,
  isKeepMonths,
  mailbox,
  neededFor,
  type NeededFor,
  type StoredRevision,
} from "@pms/core";
import { sql, type SQL } from "drizzle-orm";
import { dayThere } from "../moments.js";
import { rawRows, uuids, type Tx } from "../tenant.js";
import { nobodyCameSql } from "./absent.js";
import { openGuests, PERSON, type GuestDesk } from "./guest-writing.js";
import { IN_CREDIT, OWED } from "./money.js";

/**
 * Forgetting a guest (spec 08 GST-6, spec 13 §13.3). Who they are, what they wrote and what was
 * written about them goes from every place it stands in; the stay, its nights and its money stay,
 * because the accounts need them and they name nobody.
 */

/** What is on file about somebody: first what goes with them, then what stays. */
export interface GuestHoldings {
  bookings: number;
  messages: number;
  files: number;
  notes: number;
  reviews: number;
  arrivalForms: number;
  /** Bookings with a wish, an address or a company on them. */
  told: number;
  cards: number;
  invoices: number;
  payments: number;
  /** Sent to an owner with their first name in it. */
  statements: number;
  /** Who else has their data: the channels they booked on, by name, and whom they paid through. */
  channels: string[];
  processors: string[];
  /** Why not now, and what to look at first. */
  needed: NeededFor[];
}

/** What went, for the activity log: how much of it, and nobody's name. */
export interface Forgotten {
  guests: number;
  bookings: number;
  messages: number;
  notes: number;
  reviews: number;
}

interface Belongings {
  guests: string[];
  bookings: string[];
  threads: string[];
}

/** Who asked, and what was written to them with the answer. */
const namelessRequest = sql`guest_name_enc = null, details = details - 'guestName', resolution = resolution - '{messageToGuest,messageToAirbnb}'::text[]`;

const idsOf = async (tx: Tx, which: SQL): Promise<string[]> =>
  (await rawRows<{ id: string }>(tx, which)).map((r) => r.id);

/** Every row of these people, what they booked and where they wrote. */
async function belongings(tx: Tx, persons: readonly string[], lock = false): Promise<Belongings> {
  const held = lock ? sql`for update` : sql``;
  const theirs = sql`(select g.id from guest g where g.id = any(${uuids(persons)}) or g.same_as = any(${uuids(persons)}))`;
  // the bookings first, like everybody who writes about one: a word from the channel that is being
  // taken in ends before this, and one that comes later finds a guest who is forgotten
  const bookings = await idsOf(
    tx,
    sql`select b.id from booking b where b.guest_id in ${theirs} order by b.id ${held}`,
  );
  const guests = await idsOf(
    tx,
    sql`select g.id from guest g where g.id = any(${uuids(persons)}) or g.same_as = any(${uuids(persons)}) order by g.id ${held}`,
  );
  const threads = await idsOf(
    tx,
    sql`select t.id from message_thread t where t.guest_id = any(${uuids(guests)}) or t.booking_id = any(${uuids(bookings)}) order by t.id ${held}`,
  );
  return { guests, bookings, threads };
}

/** What there is about a person, and whether it is still needed on `today`. */
export async function guestHoldings(
  { tx }: Pick<GuestDesk, "tx">,
  person: string,
  today: string,
): Promise<GuestHoldings> {
  const { guests, bookings, threads } = await belongings(tx, [person]);
  const about = sql`(select r.id from review r where r.booking_id = any(${uuids(bookings)}))`;
  const [n] = await rawRows<Omit<GuestHoldings, "bookings" | "needed" | "channels">>(
    tx,
    sql`select
          (select count(*)::int from message m where m.thread_id = any(${uuids(threads)}) and m.kind = 'guest_message' and not ${NEVER_SAID}) as messages,
          (select count(*)::int from attachment a where a.thread_id = any(${uuids(threads)})) as files,
          (select count(*)::int from note n where ${notesAbout({ guests, bookings })})
            + (select count(*)::int from message m where m.thread_id = any(${uuids(threads)}) and m.kind = 'note') as notes,
          (select count(*)::int from ${about} x) as reviews,
          (select count(*)::int from pre_checkin f where f.booking_id = any(${uuids(bookings)})) as "arrivalForms",
          (select count(*)::int from booking b where b.id = any(${uuids(bookings)}) and coalesce(b.wishes_enc, b.address_enc) is not null) as told,
          (select count(*)::int from payment_instrument i where i.booking_id = any(${uuids(bookings)}) and i.masked_number is not null) as cards,
          (select count(*)::int from invoice i join folio f on f.id = i.folio_id where f.booking_id = any(${uuids(bookings)})) as invoices,
          (select count(*)::int from payment y join folio f on f.id = y.folio_id where f.booking_id = any(${uuids(bookings)})) as payments,
          (select count(distinct l.statement_id)::int from owner_statement_line l where l.booking_id = any(${uuids(bookings)})) as statements,
          array(select distinct a.provider from payment_attempt a where a.booking_id = any(${uuids(bookings)}) order by 1) as processors`,
  );
  const stays = await rawRows<{
    status: string;
    nobodyCame: boolean;
    departureDate: string;
    balanceMinor: number;
    depositHeld: boolean;
    moneyToCome: boolean;
    otaName: string | null;
  }>(
    tx,
    sql`select b.status, ${nobodyCameSql()} as "nobodyCame", b.departure_date::text as "departureDate", ${OWED}::float8 as "balanceMinor",
          ${DEPOSIT_HELD} as "depositHeld", ${MONEY_TO_COME} as "moneyToCome", b.ota_name as "otaName"
        from booking b where b.id = any(${uuids(bookings)}) order by b.arrival_date`,
  );
  return {
    ...n!,
    bookings: bookings.length,
    channels: [...new Set(stays.flatMap((s) => channelTitle(s.otaName) ?? []))],
    needed: neededFor(stays, today),
  };
}

/** An answer that waits for its hour, or was kept back: nobody has read it. */
const NEVER_SAID = sql`(delivery_state in ('scheduled', 'held'))`;

/** Booking `b` has a damage deposit that is not settled yet. */
const DEPOSIT_HELD = sql`(b.id in (select d.booking_id from deposit d where d.state in ('held', 'settling')))`;

/** The guest of booking `b` paid too much, or their money is on its way back and not there yet. */
const MONEY_TO_COME = sql`(${IN_CREDIT}
  or exists (select 1 from payment y join folio f on f.id = y.folio_id where f.booking_id = b.id and y.state = 'refunding')
  or exists (select 1 from booking_hold h join payment_attempt a on a.hold_id = h.id where h.booking_id = b.id and a.state = 'returning'))`;

const notesAbout = ({ guests, bookings }: Pick<Belongings, "guests" | "bookings">): SQL =>
  sql`((n.subject_type = 'booking' and n.subject_id = any(${uuids(bookings)})) or (n.subject_type = 'guest' and n.subject_id = any(${uuids(guests)})))`;

/**
 * Forget these people, all of what is about them and at once. Nothing brings them back: neither the
 * next sync, whose words from before `at` are left out, nor a word on a stay that is over. Whether
 * they may be forgotten is for the caller to know (`canForget`).
 */
export async function forgetGuests(
  desk: GuestDesk,
  persons: readonly string[],
  at: string,
): Promise<Forgotten> {
  const { tx, crypto } = desk;
  const theirs = await belongings(tx, persons, true);
  const { guests, bookings, threads } = theirs;
  if (guests.length === 0) return { guests: 0, bookings: 0, messages: 0, notes: 0, reviews: 0 };
  await forgetUnfinished(desk, guests);
  const nobody = await crypto.seal("");
  // each row stands for itself from now on: that several stays were one person's says who it was
  await tx.execute(sql`
    update guest set name_enc = ${nobody}, surname_enc = ${nobody}, email_enc = null, phone_enc = null, language = null, same_as = null,
      email_key = null, phone_key = null, name_key = null, dedupe_hash = null, keys_version = ${GUEST_KEYS_VERSION}, email_lent = false, phone_lent = false,
      news_at = null, no_news_at = null, barred_at = null, barred_by = null, barred_why_enc = null, erased_at = ${at}
    where id = any(${uuids(guests)})`);
  await tx.execute(
    sql`delete from guest_apart where guest_id = any(${uuids(guests)}) or other_id = any(${uuids(guests)})`,
  );
  const notes = await count(tx, sql`delete from note n where ${notesAbout(theirs)} returning 1`);
  const said = await forgetConversations(desk, threads, at);
  const reviews = await forgetReviews(tx, sql`r.booking_id = any(${uuids(bookings)})`, at);
  await forgetStays(tx, bookings, threads);
  return {
    guests: guests.length,
    bookings: bookings.length,
    messages: said.messages,
    notes: notes + said.notes,
    reviews,
  };
}

/**
 * Whoever books as one of these people, or writes about them, waits until this transaction is over:
 * whether they may be forgotten is asked after this, and stays true.
 */
export const holdGuests = async (
  { tx }: Pick<GuestDesk, "tx">,
  persons: readonly string[],
): Promise<void> => {
  await belongings(tx, persons, true);
};

const count = async (tx: Tx, statement: SQL): Promise<number> =>
  (await rawRows(tx, statement)).length;

/**
 * An export of the whole account that waits to be downloaded holds everybody who was here when it
 * was made. One that is asked for again does not. Answers how many were withdrawn.
 */
export const withdrawExports = ({ tx }: Pick<GuestDesk, "tx">): Promise<number> =>
  count(
    tx,
    sql`update data_export set state = 'expired', bundle = null where bundle is not null returning 1`,
  );

/** What a booking knows of its guest, everywhere but on the guest. */
async function forgetStays(
  tx: Tx,
  bookings: readonly string[],
  threads: readonly string[],
): Promise<void> {
  const theirs = sql`booking_id = any(${uuids(bookings)})`;
  await tx.execute(
    sql`update booking set wishes_enc = null, address_enc = null where id = any(${uuids(bookings)}) and coalesce(wishes_enc, address_enc) is not null`,
  );
  await tx.execute(sql`update booking_room set guest_names = '[]' where ${theirs}`);
  // revisions from before they were sealed name the guest in what was read from them, too
  const open = await rawRows<{ id: string; raw: unknown; normalised: StoredRevision }>(
    tx,
    sql`select id, raw_payload as raw, normalised from booking_revision where ${theirs} and raw_payload is not null for update`,
  );
  if (open.length > 0) {
    const rows = open.map((r) => ({
      id: r.id,
      normalised: asKeptToday(r.normalised, r.raw).normalised,
    }));
    await tx.execute(sql`
      update booking_revision r set raw_payload = null, normalised = x.normalised
      from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(id uuid, normalised jsonb) where r.id = x.id`);
  }
  await tx.execute(
    sql`update booking_revision set raw_sealed = null where ${theirs} and raw_sealed is not null`,
  );
  await tx.execute(
    sql`update pre_checkin set guests = '[]', preferences = null, preferences_enc = null, arrival_time = null, id_document_ref = null where ${theirs}`,
  );
  await tx.execute(
    sql`update booking_request set ${namelessRequest} where ${theirs} or thread_id = any(${uuids(threads)})`,
  );
  await tx.execute(
    sql`update booking_hold set guest_enc = null where ${theirs} and guest_enc is not null`,
  );
  await tx.execute(sql`delete from guest_session where ${theirs}`);
  // what the team typed about them, and what was still to be sent
  await tx.execute(
    sql`update stay_state set no_show_reason = null where ${theirs} and no_show_reason is not null`,
  );
  await tx.execute(sql`
    update payment_schedule set note = null, link_token_hash = null, link_token_enc = null,
      settled_at = case when state = 'scheduled' then now() else settled_at end, state = case when state = 'scheduled' then 'cancelled' else state end
    where ${theirs}`);
  // a deposit is an amount, a day and why something was kept; only the way to it is closed
  await tx.execute(
    sql`update deposit set link_token_hash = null, link_token_enc = null where ${theirs} and link_token_hash is not null`,
  );
  await tx.execute(sql`delete from automation_run where ${theirs} and state = 'held'`);
  // like a card whose time is up (PCI-4): that the guest agreed to it stays on record
  await tx.execute(sql`
    update payment_instrument set masked_number = null, expiry = null, cardholder = null, provider_token_ref = null, vcc_balance_minor = null,
      purge_after = coalesce(purge_after, now())
    where ${theirs}`);
  // "Ana S. · Airbnb · night 2026-10-03": the one word of a sent statement that may change (INV-13)
  await tx.execute(sql`
    update owner_statement_line set description = regexp_replace(description, '^.*( · [^·]* · [^·]*)$', 'Guest\\1')
    where ${theirs} and kind = 'booking_revenue'`);
}

/**
 * Somebody who is on file and began to book again without finishing. When they paid and their money
 * is not back yet, what they typed says whose it is: it goes afterwards (`retention.purge`).
 */
async function forgetUnfinished(
  { tx, crypto }: GuestDesk,
  guests: readonly string[],
): Promise<void> {
  const known = await openGuests({ tx, crypto }, sql`g.id = any(${uuids(guests)})`);
  const boxes = new Set(known.flatMap((g) => mailbox(g.email) ?? []));
  if (boxes.size === 0) return;
  const begun = await rawRows<{ id: string; sealed: string }>(
    tx,
    sql`select h.id, h.guest_enc as sealed from booking_hold h where h.booking_id is null and h.guest_enc is not null
          and not exists (select 1 from payment_attempt a where a.hold_id = h.id and a.state = 'returning')`,
  );
  const theirs: string[] = [];
  for (const hold of begun) {
    const { email } = JSON.parse(await crypto.open(hold.sealed)) as { email?: string };
    if (boxes.has(mailbox(email) ?? "")) theirs.push(hold.id);
  }
  await tx.execute(sql`update booking_hold set guest_enc = null where id = any(${uuids(theirs)})`);
}

/**
 * What was written in these conversations. The messages stay as empty rows: when somebody wrote and
 * how fast they were answered is in the figures, and the sync knows that it has them already.
 */
export async function forgetConversations(
  { tx, crypto }: Pick<GuestDesk, "tx" | "crypto">,
  threads: readonly string[],
  at: string,
): Promise<{ messages: number; notes: number }> {
  if (threads.length === 0) return { messages: 0, notes: 0 };
  const those = sql`thread_id = any(${uuids(threads)})`;
  await tx.execute(sql`delete from attachment where ${those}`);
  await tx.execute(sql`delete from message_draft where ${those}`);
  await tx.execute(sql`delete from auto_answer where ${those}`);
  await tx.execute(sql`delete from message where ${those} and ${NEVER_SAID}`);
  const notes = await count(
    tx,
    sql`delete from message where ${those} and kind = 'note' returning 1`,
  );
  const messages = await count(
    tx,
    sql`update message set body_enc = ${await crypto.seal("")}, original_enc = null, translation_enc = null, translation_lang = null, assist = null,
          delivery_error = null, delivery_state = case when delivery_state = 'queued' then 'failed' else delivery_state end
        where ${those} and kind = 'guest_message' returning 1`,
  );
  await tx.execute(sql`
    update message_thread set guest_name_enc = null, guest_language = null, tags = '[]', triage = null, answer_needed = false, state = 'closed', state_reason = null,
      unread_count = 0, first_response_due_at = null, snoozed_until = null, automation_handover = false, erased_at = ${at}, updated_at = ${at}
    where id = any(${uuids(threads)})`);
  await tx.execute(sql`update booking_request set ${namelessRequest} where ${those}`);
  return { messages, notes };
}

/** The words of these reviews, theirs and ours. The score stays: an average names nobody. */
async function forgetReviews(tx: Tx, which: SQL, at: string): Promise<number> {
  const reviews = await idsOf(
    tx,
    sql`update review r set body = '', guest_name_enc = null, guest_review = null, erased_at = ${at}, can_respond = false, response_due_at = null,
          guest_review_state = case when r.guest_review_state = 'sent' then 'sent' end,
          response_state = case when r.response_state in ('pending', 'queued') then 'not_supported' else r.response_state end
        where ${which} returning r.id`,
  );
  if (reviews.length > 0)
    await tx.execute(sql`
      update review_response set body = '', delivery_error = null, delivery_state = case when delivery_state = 'queued' then 'failed' else delivery_state end
      where review_id = any(${uuids(reviews)})`);
  return reviews.length;
}

/**
 * How long this host keeps guests after they were last here (spec 13 §13.4): in months, or `never`
 * to forget them only by hand. Null as long as nobody has decided: accounts from before there was a
 * choice lose nothing without being asked.
 */
export type GuestsKept = number | "never" | null;
const KEPT = "guests_kept_months";

export async function guestsKept({ tx, orgId }: Omit<GuestDesk, "crypto">): Promise<GuestsKept> {
  const [row] = await rawRows<{ kept: string | null }>(
    tx,
    sql`select settings->>${KEPT} as kept from organization where id = ${orgId}`,
  );
  if (row?.kept === "never") return "never";
  const months = Number(row?.kept);
  return isKeepMonths(months) ? months : null;
}

export async function keepGuests(
  { tx, orgId }: Omit<GuestDesk, "crypto">,
  kept: Exclude<GuestsKept, null>,
): Promise<void> {
  await tx.execute(
    sql`update organization set settings = settings || jsonb_build_object(${KEPT}::text, ${String(kept)}::text), updated_at = now() where id = ${orgId}`,
  );
}

/** Until when somebody has to have left, or written, to be forgotten now. */
export interface Due {
  /** The latest day that is long enough ago (`forgottenUntil`). */
  until: string;
  limit: number;
}

/**
 * The people whose last stay and last message are that long ago (spec 13 §13.4), those first who
 * have waited longest. Somebody who is not wanted back is still needed, and so is somebody whose
 * deposit is still held or who has money to come.
 */
export async function guestsToForget({ tx }: Pick<GuestDesk, "tx">, due: Due): Promise<string[]> {
  return idsOf(
    tx,
    sql`select x.person as id from (${lastHeardOf}) x where x.person is not null group by x.person
        having max(x.at) <= ${due.until}::date and not bool_or(x.kept) order by max(x.at), x.person limit ${due.limit}`,
  );
}

/** The day something was last heard of one person: their time starts then (`forgetOn`). */
export async function lastHeardOn(
  { tx }: Pick<GuestDesk, "tx">,
  person: string,
): Promise<string | null> {
  const rows = sql`(select g.id from guest g where g.id = ${person} or g.same_as = ${person})`;
  const [last] = await rawRows<{ at: string | null }>(
    tx,
    sql`select coalesce(greatest((select max(b.departure_date) from booking b where b.guest_id in ${rows}),
            (select max(${dayThere(sql`t.last_message_at`)}) from message_thread t join property p on p.id = t.property_id where t.guest_id in ${rows})),
          (select max(${dayThere(sql`g.created_at`)}) from guest g join property p on p.id = g.property_id where g.id in ${rows}))::text as at`,
  );
  return last?.at ?? null;
}

export interface GuestsDue {
  due: number;
  /** Would be, if they were not kept: not wanted back, or the host still has money of theirs. */
  kept: number;
}

/** How many are due by each of these days, in their order. */
export async function guestsDue(
  { tx }: Pick<GuestDesk, "tx">,
  untils: readonly string[],
): Promise<GuestsDue[]> {
  const counts = untils.map(
    (until) =>
      sql`jsonb_build_object('due', count(*) filter (where not kept and at <= ${until}::date), 'kept', count(*) filter (where kept and at <= ${until}::date))`,
  );
  const [row] = await rawRows<{ counts: GuestsDue[] }>(
    tx,
    sql`select jsonb_build_array(${sql.join(counts, sql`, `)}) as counts from (
          select bool_or(x.kept) as kept, max(x.at) as at from (${lastHeardOf}) x where x.person is not null group by x.person) p`,
  );
  return row!.counts;
}

/** Each day something was heard of a person, and whether it keeps them: read once. */
const lastHeardOf = sql`
  select (select ${PERSON} from guest g where g.id = b.guest_id and g.erased_at is null) as person, b.departure_date as at,
    (${DEPOSIT_HELD} or ${MONEY_TO_COME}) as kept
  from booking b where b.guest_id is not null
  union all select ${PERSON}, case when g.id in (select b.guest_id from booking b where b.guest_id is not null) then '-infinity' else ${dayThere(sql`g.created_at`)} end, g.barred_at is not null
  from guest g join property p on p.id = g.property_id where g.erased_at is null
  union all select (select ${PERSON} from guest g where g.id = t.guest_id and g.erased_at is null), ${dayThere(sql`t.last_message_at`)}, false
  from message_thread t join property p on p.id = t.property_id where t.guest_id is not null and t.last_message_at is not null`;

/**
 * Words of people who are not on file as guests: somebody who asked and never booked, or who wrote
 * once more after they were forgotten, and reviews of stays we do not know. How many were emptied.
 */
export async function forgetPassersBy(desk: GuestDesk, due: Due, at: string): Promise<number> {
  const { tx } = desk;
  const threads = await idsOf(
    tx,
    sql`select t.id from message_thread t join property p on p.id = t.property_id left join booking b on b.id = t.booking_id left join guest g on g.id = coalesce(t.guest_id, b.guest_id)
        where (g.id is null or g.erased_at is not null) and ${dayThere(sql`coalesce(t.last_message_at, t.created_at)`)} <= ${due.until}::date
          and (t.erased_at is null or t.last_message_at > t.erased_at)
        order by t.id limit ${due.limit}`,
  );
  await forgetConversations(desk, threads, at);
  const reviews = await forgetReviews(
    tx,
    sql`r.id in (select x.id from review x join property p on p.id = x.property_id left join booking b on b.id = x.booking_id where x.erased_at is null and b.guest_id is null
          and ${dayThere(sql`coalesce(x.received_at, x.inserted_at)`)} <= ${due.until}::date order by x.id limit ${due.limit})`,
    at,
  );
  const requests = await count(
    tx,
    sql`update booking_request set ${namelessRequest}
        where id in (select r.id from booking_request r join property p on p.id = r.property_id left join message_thread t on t.id = r.thread_id left join guest g on g.id = t.guest_id
          where r.booking_id is null and (g.id is null or g.erased_at is not null) and (r.guest_name_enc is not null or r.details ? 'guestName')
          and ${dayThere(sql`r.provider_inserted_at`)} <= ${due.until}::date order by r.id limit ${due.limit}) returning 1`,
  );
  return threads.length + reviews + requests;
}
