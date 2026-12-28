import {
  Id,
  type Crypto,
  type PayNow,
  type Quote,
  type StayQuoteState,
  type StayQuoteExtra,
} from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { sql } from "drizzle-orm";

/** Whom a quote is for. Without an email address the host hands the link over. */
export interface QuoteGuest {
  name: string;
  surname: string;
  email: string | null;
  phone: string | null;
}

/** What the host decides about a quote. */
export interface StayQuoteTerms {
  propertyId: string;
  roomTypeId: string;
  ratePlanId: string;
  arrivalDate: string;
  departureDate: string;
  adults: number;
  children: number;
  childAges: number[];
  quote: Quote;
  listMinor: number | null;
  extras: StayQuoteExtra[];
  payNow: PayNow;
  guest: QuoteGuest;
  words: string | null;
  language: string;
  validUntil: string;
  keepFree: boolean;
  remind: boolean;
}

export interface StayQuoteRow extends Omit<StayQuoteTerms, "guest"> {
  id: string;
  /** Null once it was erased. */
  guest: QuoteGuest | null;
  property: string;
  roomType: string;
  ratePlan: string;
  /** Whether the listing has rooms of several kinds, so that the kind says something. */
  multiUnit: boolean;
  timezone: string;
  state: StayQuoteState;
  sentAt: string | null;
  seenAt: string | null;
  remindedAt: string | null;
  acceptedAt: string | null;
  bookingId: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  /** Every night still has a room, the ones it keeps included. */
  free: boolean;
  hold: QuoteHold | null;
}

/** The nights a quote keeps free, or that its guest is paying for. */
export interface QuoteHold {
  id: string;
  expiresAt: string;
  /** The guest is at the payment: the price must not change under them. */
  paying: boolean;
}

export interface KeptNights {
  quoteId: string;
  propertyId: string;
  roomTypeId: string;
  from: string;
  /** The day they leave. */
  to: string;
  /** Their first name. */
  guest: string | null;
}

const iso = (column: ReturnType<typeof sql>) =>
  sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

/** Quotes for one guest (spec 10 §10.5b). */
export class DrizzleStayQuoteRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  private async values(t: StayQuoteTerms) {
    const { guest, words, quote, ...rest } = t;
    return {
      ...rest,
      quote: quote as unknown as Record<string, unknown>,
      guestEnc: await this.crypto.seal(JSON.stringify(guest)),
      wordsEnc: words ? await this.crypto.seal(words) : null,
    };
  }

  async create(t: StayQuoteTerms, by: string | null, at: string): Promise<string> {
    const token = this.crypto.randomToken(32);
    const id = Id.next();
    await this.tx.insert(s.stayQuote).values({
      id,
      orgId: this.orgId,
      ...(await this.values(t)),
      tokenHash: this.crypto.sha256Hex(token),
      tokenEnc: await this.crypto.seal(token),
      createdBy: by,
      createdAt: at,
      updatedAt: at,
    });
    return id;
  }

  /** Other terms under the same address. Nobody has seen these yet, and the link works again. */
  async change(id: string, t: StayQuoteTerms): Promise<void> {
    await this.tx
      .update(s.stayQuote)
      .set({
        ...(await this.values(t)),
        state: "open",
        seenAt: null,
        remindedAt: null,
        updatedAt: sql`now()`,
      })
      .where(sql`${s.stayQuote.id} = ${id}`);
  }

  async update(
    id: string,
    patch: Partial<{
      state: StayQuoteState;
      validUntil: string;
      createdBy: string;
      sentAt: string;
      seenAt: string;
      remindedAt: string | null;
      acceptedAt: string;
      bookingId: string;
    }>,
  ): Promise<void> {
    await this.tx
      .update(s.stayQuote)
      .set({ ...patch, updatedAt: sql`now()` })
      .where(sql`${s.stayQuote.id} = ${id}`);
  }

  /** Keeps two answers to one quote, or an answer and a change, from passing each other. */
  async lock(id: string): Promise<boolean> {
    const rows = await rawRows(this.tx, sql`select 1 from stay_quote where id = ${id} for update`);
    return rows.length > 0;
  }

  async get(id: string, nowIso: string): Promise<StayQuoteRow | null> {
    const [r] = await this.read(sql`where q.id = ${id}`, nowIso);
    return r ?? null;
  }

  /** Those that wait for an answer first, the one that ends next on top; then the rest, newest first. */
  async list(
    nowIso: string,
    q: { propertyId?: string | null; openOnly?: boolean; limit?: number } = {},
  ): Promise<StayQuoteRow[]> {
    return this.read(
      sql`where true ${q.propertyId ? sql`and q.property_id = ${q.propertyId}` : sql``}
            ${q.openOnly ? sql`and q.state = 'open' and q.valid_until > ${nowIso}` : sql``}
          order by q.state = 'open' and q.valid_until > ${nowIso} desc,
            case when q.state = 'open' and q.valid_until > ${nowIso} then q.valid_until end,
            q.updated_at desc, q.id
          limit ${q.limit ?? 100}`,
      nowIso,
    );
  }

  private async read(rest: ReturnType<typeof sql>, nowIso: string): Promise<StayQuoteRow[]> {
    const rows = await rawRows<
      Omit<StayQuoteRow, "guest" | "words" | "hold"> & {
        guest_enc: string | null;
        words_enc: string | null;
        hold_id: string | null;
        hold_until: string | null;
        paying: boolean | null;
      }
    >(
      this.tx,
      sql`select q.id, q.property_id as "propertyId", q.room_type_id as "roomTypeId", q.rate_plan_id as "ratePlanId",
            p.title as property, rt.title as "roomType", rp.title as "ratePlan", p.kind = 'multi_unit' as "multiUnit", p.timezone,
            q.arrival_date::text as "arrivalDate", q.departure_date::text as "departureDate", q.adults, q.children,
            q.child_ages as "childAges", q.quote, q.list_minor::float8 as "listMinor", q.extras, q.pay_now as "payNow",
            q.guest_enc, q.words_enc, q.language, ${iso(sql`q.valid_until`)} as "validUntil", q.keep_free as "keepFree",
            q.remind, q.state, ${iso(sql`q.sent_at`)} as "sentAt", ${iso(sql`q.seen_at`)} as "seenAt",
            ${iso(sql`q.reminded_at`)} as "remindedAt", ${iso(sql`q.accepted_at`)} as "acceptedAt",
            q.booking_id as "bookingId", q.created_by as "createdBy", u.name as "createdByName",
            ${iso(sql`q.created_at`)} as "createdAt",
            h.id as hold_id, ${iso(sql`h.expires_at`)} as hold_until, h.paying,
            h.id is not null or not exists (
              select 1 from generate_series(q.arrival_date, q.departure_date - 1, '1 day') d
                left join availability_day a on a.room_type_id = q.room_type_id and a.date = d::date
              where coalesce(a.available, 0) < 1) as free
          from stay_quote q join property p on p.id = q.property_id
            join room_type rt on rt.id = q.room_type_id join rate_plan rp on rp.id = q.rate_plan_id
            left join "user" u on u.id = q.created_by
            left join lateral (
              select id, expires_at, (payment_intent_id is not null and payment_started_at > ${nowIso}::timestamptz - interval '30 minutes')
                  or (idempotency_key is not null and updated_at > now() - interval '1 minute') as paying
                from booking_hold
                where stay_quote_id = q.id and state = 'held' and expires_at > ${nowIso}) h on true
          ${rest}`,
    );
    return Promise.all(
      rows.map(async ({ guest_enc, words_enc, hold_id, hold_until, paying, ...r }) => ({
        ...r,
        guest: guest_enc ? (JSON.parse(await this.crypto.open(guest_enc)) as QuoteGuest) : null,
        words: words_enc ? await this.crypto.open(words_enc) : null,
        hold:
          hold_id && hold_until
            ? { id: hold_id, expiresAt: hold_until, paying: paying === true }
            : null,
      })),
    );
  }

  async token(id: string): Promise<string | null> {
    const [r] = await rawRows<{ token_enc: string }>(
      this.tx,
      sql`select token_enc from stay_quote where id = ${id}`,
    );
    return r ? this.crypto.open(r.token_enc) : null;
  }

  /** The hold that belongs to a quote, also one whose time is up and that nobody gave back yet. */
  async heldBy(id: string): Promise<string | null> {
    const [r] = await rawRows<{ id: string }>(
      this.tx,
      sql`select id from booking_hold where stay_quote_id = ${id} and state = 'held'`,
    );
    return r?.id ?? null;
  }

  /** The nights that quotes keep free in a period and for whom, for the calendar. */
  async nightsKept(q: {
    from: string;
    to: string;
    propertyIds: readonly string[];
    nowIso: string;
  }): Promise<KeptNights[]> {
    if (q.propertyIds.length === 0) return [];
    const rows = await rawRows<Omit<KeptNights, "guest"> & { guest_enc: string | null }>(
      this.tx,
      sql`select q.id as "quoteId", h.property_id as "propertyId", h.room_type_id as "roomTypeId",
            h.arrival_date::text as "from", h.departure_date::text as "to", q.guest_enc
          from booking_hold h join stay_quote q on q.id = h.stay_quote_id
          where h.state = 'held' and h.expires_at > ${q.nowIso}
            and h.arrival_date <= ${q.to} and h.departure_date > ${q.from}
            and h.property_id in (${sql.join(
              q.propertyIds.map((id) => sql`${id}`),
              sql`, `,
            )})
          order by h.arrival_date, q.id`,
    );
    return Promise.all(
      rows.map(async ({ guest_enc, ...r }) => ({
        ...r,
        guest: guest_enc
          ? (JSON.parse(await this.crypto.open(guest_enc)) as QuoteGuest).name || null
          : null,
      })),
    );
  }
}

/** Quotes that end within a day and whose guest was not reminded, across tenants. */
export async function quotesEndingSoon(
  tx: Tx,
  q: { nowIso: string; before: string },
  limit = 500,
): Promise<Array<{ orgId: string; id: string; timezone: string }>> {
  return rawRows(
    tx,
    sql`select q.org_id as "orgId", q.id, p.timezone from stay_quote q join property p on p.id = q.property_id
        where q.state = 'open' and q.remind and q.sent_at is not null and q.reminded_at is null
          and q.valid_until > ${q.nowIso} and q.valid_until <= ${q.before}
        order by q.valid_until limit ${limit}`,
  );
}

/** Whom a quote was for is erased once nobody can need it any more: a booking has the guest of its own. */
export async function eraseOldQuoteGuests(tx: Tx, endedBefore: string): Promise<number> {
  const rows = await rawRows(
    tx,
    sql`update stay_quote set guest_enc = null, words_enc = null, updated_at = now()
        where guest_enc is not null and greatest(valid_until, updated_at) < ${endedBefore} returning id`,
  );
  return rows.length;
}
