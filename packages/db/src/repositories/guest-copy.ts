import { bookingReference, byText, cardName, channelTitle, localTime, Money } from "@pms/core";
import { sql, type SQL } from "drizzle-orm";
import { rawRows, type Tx } from "../tenant.js";
import { nobodyCameSql } from "./absent.js";
import { BOOKED_AT_ISO } from "./booked-at.js";
import { openGuests, type GuestDesk } from "./guest-writing.js";
import { DrizzleGuestRepository } from "./guests.js";
import { STAY_TOTAL } from "./money.js";
import { ARRIVAL_HOUR, openHome, openWishes, SEALED_WISHES, type SealedWishes } from "./told.js";

/**
 * Everything we know about a guest, in words they can read (spec 08 GST-7, spec 13 §13.3): what a
 * host owes a guest who asks what is kept about them. Money is written as in a shop ("120.50"),
 * days as "2026-10-04", moments as "2026-10-04T15:00:00Z".
 */
export interface GuestCopy {
  /** How they booked, one entry for each way: a channel lends an address for each stay. */
  known: Array<{
    name: string;
    email: string | null;
    phone: string | null;
    country: string | null;
    language: string | null;
  }>;
  news: { agreedOn: string | null; refusedOn: string | null };
  /** "Do not host again", since when and why; no reason when our own words are left out. */
  notWelcome: { since: string; reason: string | null } | null;
  stays: CopiedStay[];
  messages: Array<{ at: string; from: "guest" | "host"; text: string; files: string[] }>;
  requests: Array<{ at: string; kind: string; stay: Record<string, unknown>; answer: string }>;
  reviews: Array<{
    at: string;
    channel: string | null;
    rating: number;
    text: string;
    answer: string | null;
    /** What was written about the guest, for a channel that asks for it. */
    aboutThem: string[];
  }>;
  /** What the team wrote about them, for itself, and the labels on their conversations. */
  notes: Array<{ at: string; text: string }>;
  labels: string[];
}

/** Without what the team wrote for itself: a note may name somebody else. */
export const withoutOurNotes = (copy: GuestCopy): GuestCopy => ({
  ...copy,
  notWelcome: copy.notWelcome && { ...copy.notWelcome, reason: null },
  notes: [],
  labels: [],
});

export interface CopiedStay {
  reference: string;
  property: string;
  /** Null when they booked with us directly. */
  channel: string | null;
  status: "confirmed" | "cancelled" | "no_show";
  bookedAt: string;
  arrival: string;
  departure: string;
  expectedAt: string | null;
  adults: number;
  children: number;
  infants: number;
  guests: string[];
  askedFor: string[];
  address: { line?: string; postcode?: string; city?: string } | null;
  company: { name: string; number?: string } | null;
  currency: string;
  /** Everything the stay costs, as the bill and the pages say it. */
  price: string;
  bill: Array<{ on: string; kind: string; what: string; amount: string }>;
  /** What they were asked to pay and by when, with what was written to them about it. */
  asked: Array<{ by: string; what: string; note: string | null; amount: string; state: string }>;
  payments: Array<{ on: string; how: string; amount: string; reason: string | null }>;
  /** What was asked for against damage, the day they left it, and what of it was kept and why. */
  deposits: Array<{
    on: string | null;
    amount: string;
    state: string;
    kept: string;
    reason: string | null;
  }>;
  invoices: Array<{ on: string; number: string; amount: string }>;
  cards: Array<{ card: string; expiry: string | null; keptSince: string | null }>;
}

const UTC = `'YYYY-MM-DD"T"HH24:MI:SS"Z"'`;
const instant = (at: SQL): SQL => sql`to_char(${at} at time zone 'utc', ${sql.raw(UTC)})`;

/** What stands under a booking, by booking. */
async function under<T extends { booking: string }>(tx: Tx, query: SQL): Promise<Map<string, T[]>> {
  const all = new Map<string, T[]>();
  for (const row of await rawRows<T>(tx, query))
    all.set(row.booking, [...(all.get(row.booking) ?? []), row]);
  return all;
}

export async function guestCopy(desk: GuestDesk, person: string): Promise<GuestCopy | null> {
  const { tx, crypto } = desk;
  const rows = await openGuests({ tx, crypto }, sql`g.id = ${person} or g.same_as = ${person}`);
  if (rows.length === 0) return null;
  const mine = sql`(select g.id from guest g where g.id = ${person} or g.same_as = ${person})`;
  const booked = sql`(select b.id from booking b where b.guest_id in ${mine})`;
  const known = new Map(
    rows.map((g) => {
      const { email, phone, country, language } = g;
      const one = { name: `${g.name} ${g.surname}`.trim(), email, phone, country, language };
      return [JSON.stringify(one), one];
    }),
  );
  const guests = new DrizzleGuestRepository(tx, desk.orgId, crypto);
  const barring = await guests.barring(person);
  return {
    known: [...known.values()],
    news: await guests.news(person),
    notWelcome: barring && { since: barring.since, reason: barring.why },
    stays: await copiedStays(desk, booked),
    ...(await copiedWords(desk, mine, booked)),
  };
}

async function copiedStays({ tx, crypto }: GuestDesk, booked: SQL): Promise<CopiedStay[]> {
  const stays = await rawRows<{
    id: string;
    code: string | null;
    property: string;
    zone: string;
    ota: string | null;
    status: string;
    absent: boolean;
    bookedAt: string;
    arrival: string;
    departure: string;
    expectedAt: string | null;
    currency: string;
    total: string;
    home: string | null;
    wishes: SealedWishes;
  }>(
    tx,
    sql`select b.id, b.ota_reservation_code as code, p.title as property, p.timezone as zone, b.ota_name as ota, b.status, ${nobodyCameSql()} as absent,
          ${BOOKED_AT_ISO} as "bookedAt", b.arrival_date::text as arrival, b.departure_date::text as departure, ${ARRIVAL_HOUR} as "expectedAt",
          b.currency, ${STAY_TOTAL}::bigint as total, b.address_enc as home, ${SEALED_WISHES} as wishes
        from booking b join property p on p.id = b.property_id where b.id in ${booked} order by b.arrival_date, b.id`,
  );
  const rooms = await under<{
    booking: string;
    occupancy: { adults?: number; children?: number; infants?: number };
    names: Array<{ name?: string; surname?: string }>;
  }>(
    tx,
    sql`select booking_id as booking, occupancy, guest_names as names from booking_room where booking_id in ${booked} order by id`,
  );
  const forms = await under<{ booking: string; names: Array<{ name?: string; surname?: string }> }>(
    tx,
    sql`select booking_id as booking, guests as names from pre_checkin where booking_id in ${booked}`,
  );
  const lines = await under<{
    booking: string;
    on: string;
    kind: string;
    what: string;
    minor: string;
  }>(
    tx,
    sql`select f.booking_id as booking, l.date::text as on, l.kind, l.description as what, l.amount_minor as minor
        from folio f join folio_line l on l.folio_id = f.id where f.booking_id in ${booked} order by l.date, l.created_at, l.id`,
  );
  const asked = await under<{
    booking: string;
    by: string;
    what: string;
    note: string | null;
    minor: string;
    state: string;
  }>(
    tx,
    sql`select booking_id as booking, due_on::text as by, name as what, note, amount_minor as minor, state
        from payment_schedule where booking_id in ${booked} order by due_on, created_at, id`,
  );
  const payments = await under<{
    booking: string;
    at: string;
    how: string;
    minor: string;
    reason: string | null;
  }>(
    tx,
    sql`select f.booking_id as booking, ${instant(sql`y.received_at`)} as at, y.method as how, y.amount_minor as minor, y.reason
        from folio f join payment y on y.folio_id = f.id where f.booking_id in ${booked} and y.state <> 'failed' order by y.received_at, y.id`,
  );
  const deposits = await under<{
    booking: string;
    at: string | null;
    minor: string;
    state: string;
    kept: string;
    reason: string | null;
  }>(
    tx,
    sql`select booking_id as booking, ${instant(sql`held_at`)} as at, amount_minor as minor, state, kept_minor as kept, reason
        from deposit where booking_id in ${booked} order by created_at, id`,
  );
  const invoices = await under<{ booking: string; at: string; number: string; minor: string }>(
    tx,
    sql`select f.booking_id as booking, ${instant(sql`i.issued_at`)} as at, i.number, i.total_minor as minor
        from folio f join invoice i on i.folio_id = f.id where f.booking_id in ${booked} order by i.issued_at`,
  );
  const cards = await under<{
    booking: string;
    type: string | null;
    number: string | null;
    expiry: string | null;
    kept: string | null;
  }>(
    tx,
    // a card a guest let us keep for what is still to come, or the one a channel sent
    sql`select booking_id as booking, card_type as type, masked_number as number, expiry, case when type = 'saved_card' then ${instant(sql`created_at`)} end as kept
        from payment_instrument where booking_id in ${booked} and coalesce(masked_number, provider_token_ref) is not null order by created_at`,
  );
  const out: CopiedStay[] = [];
  for (const b of stays) {
    const money = (minor: string) => Money.of(Number(minor), b.currency).toDecimalString();
    const day = (at: string) => localTime(Date.parse(at), b.zone).date;
    const inRooms = rooms.get(b.id) ?? [];
    const people = (kind: "adults" | "children" | "infants") =>
      inRooms.reduce((n, r) => n + (r.occupancy[kind] ?? 0), 0);
    const names = [...inRooms, ...(forms.get(b.id) ?? [])]
      .flatMap((r) => r.names)
      .map((g) => `${g.name ?? ""} ${g.surname ?? ""}`.trim())
      .filter(Boolean);
    const home = await openHome(crypto, b.home);
    const wishes = await openWishes(crypto, b.wishes);
    out.push({
      reference: b.code ?? bookingReference(b.id),
      property: b.property,
      channel: channelTitle(b.ota),
      status: b.status === "cancelled" ? "cancelled" : b.absent ? "no_show" : "confirmed",
      bookedAt: b.bookedAt,
      arrival: b.arrival,
      departure: b.departure,
      expectedAt: b.expectedAt,
      adults: people("adults"),
      children: people("children"),
      infants: people("infants"),
      guests: [...new Set(names)],
      askedFor: [...wishes.booking, ...wishes.form],
      address: home.address ?? null,
      company: home.company
        ? {
            name: home.company.name,
            ...(home.company.number ? { number: home.company.number } : {}),
          }
        : null,
      currency: b.currency,
      price: money(b.total),
      bill: (lines.get(b.id) ?? []).map((l) => ({
        on: l.on,
        kind: l.kind,
        what: l.what,
        amount: money(l.minor),
      })),
      asked: (asked.get(b.id) ?? []).map((a) => ({
        by: a.by,
        what: a.what,
        note: a.note,
        amount: money(a.minor),
        state: a.state,
      })),
      payments: (payments.get(b.id) ?? []).map((y) => ({
        on: day(y.at),
        how: y.how,
        amount: money(y.minor),
        reason: y.reason,
      })),
      deposits: (deposits.get(b.id) ?? []).map((d) => ({
        on: d.at && day(d.at),
        amount: money(d.minor),
        state: d.state,
        kept: money(d.kept),
        reason: d.reason,
      })),
      invoices: (invoices.get(b.id) ?? []).map((i) => ({
        on: day(i.at),
        number: i.number,
        amount: money(i.minor),
      })),
      cards: (cards.get(b.id) ?? []).map((c) => ({
        card: cardName(c.type, c.number),
        expiry: c.expiry,
        keptSince: c.kept,
      })),
    });
  }
  return out;
}

async function copiedWords(
  { tx, crypto }: GuestDesk,
  mine: SQL,
  booked: SQL,
): Promise<Pick<GuestCopy, "messages" | "requests" | "reviews" | "notes" | "labels">> {
  const threads = sql`(select t.id from message_thread t where t.guest_id in ${mine} or t.booking_id in ${booked})`;
  const said = await rawRows<{
    id: string;
    at: string;
    kind: string;
    inbound: boolean;
    sealed: string;
    files: string[];
  }>(
    tx,
    sql`select m.id, ${instant(sql`m.sent_at`)} as at, m.kind, m.direction = 'inbound' as inbound, m.body_enc as sealed,
          array(select a.filename from attachment a where a.message_id = m.id order by a.created_at) as files
        from message m where m.thread_id in ${threads} and (m.kind = 'note' or m.delivery_state in ('sent', 'received')) order by m.sent_at, m.created_at`,
  );
  const messages: GuestCopy["messages"] = [];
  const notes: GuestCopy["notes"] = [];
  for (const m of said) {
    const text = await crypto.open(m.sealed);
    if (m.kind === "note") notes.push({ at: m.at, text });
    else messages.push({ at: m.at, from: m.inbound ? "guest" : "host", text, files: m.files });
  }
  notes.push(
    ...(await rawRows<{ at: string; text: string }>(
      tx,
      sql`select ${instant(sql`n.created_at`)} as at, n.body as text from note n
          where (n.subject_type = 'booking' and n.subject_id in ${booked}) or (n.subject_type = 'guest' and n.subject_id in ${mine}) order by n.created_at`,
    )),
  );
  const requests = await rawRows<{
    at: string;
    kind: string;
    details: Record<string, unknown>;
    state: string;
    words: string | null;
  }>(
    tx,
    sql`select ${instant(sql`r.provider_inserted_at`)} as at, r.kind, r.details, r.state, r.resolution->>'messageToGuest' as words
        from booking_request r where r.booking_id in ${booked} or r.thread_id in ${threads} order by r.provider_inserted_at`,
  );
  const reviews = await rawRows<{
    at: string;
    ota: string;
    rating: number;
    text: string;
    answer: string | null;
    about: { publicReview?: string; privateReview?: string } | null;
  }>(
    tx,
    sql`select ${instant(sql`coalesce(r.received_at, r.inserted_at)`)} as at, r.ota, r.rating, r.body as text, r.guest_review as about,
          (select x.body from review_response x where x.review_id = r.id order by x.created_at desc limit 1) as answer
        from review r where r.booking_id in ${booked} order by coalesce(r.received_at, r.inserted_at)`,
  );
  const labels = await rawRows<{ label: string }>(
    tx,
    sql`select distinct x.label from message_thread t cross join lateral jsonb_array_elements_text(t.tags) x(label) where t.id in ${threads} order by 1`,
  );
  return {
    messages,
    labels: labels.map((l) => l.label),
    notes: notes.sort((a, b) => byText(a.at, b.at)),
    requests: requests.map((r) => ({
      at: r.at,
      kind: r.kind,
      stay: r.details,
      answer: [r.state, r.words].filter(Boolean).join(": "),
    })),
    reviews: reviews.map((r) => ({
      at: r.at,
      channel: channelTitle(r.ota),
      rating: r.rating,
      text: r.text,
      answer: r.answer,
      aboutThem: [r.about?.publicReview, r.about?.privateReview].filter(
        (x): x is string => typeof x === "string" && x !== "",
      ),
    })),
  };
}
