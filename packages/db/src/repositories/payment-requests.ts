import { sql } from "drizzle-orm";
import {
  Id,
  type Crypto,
  type PaymentAttempt,
  type PaymentRequestKind,
  type PaymentRequestState,
} from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";
import { BOOKING_DUE, PAID } from "./booking-money.js";

/** A stay as far as asking for its money goes: who, where, how to write to them, what is open. */
export interface StayMoney {
  bookingId: string;
  propertyId: string;
  property: string;
  timezone: string;
  reference: string;
  /** Null for a direct booking. */
  channel: string | null;
  cancelled: boolean;
  currency: string;
  arrival: string;
  departure: string;
  openMinor: number;
  paidMinor: number;
  guestFirstName: string;
  guestLanguage: string | null;
  /** Whether a direct guest can be written to at all. */
  hasEmail: boolean;
}

export interface PaymentRequestRow {
  id: string;
  bookingId: string;
  propertyId: string;
  kind: PaymentRequestKind;
  label: string | null;
  amountMinor: number | null;
  currency: string;
  state: PaymentRequestState;
  scheduleId: string | null;
  remind: boolean;
  sentAt: string | null;
  seenAt: string | null;
  remindedAt: string | null;
  toldAt: string | null;
  paidAt: string | null;
  paidMinor: number | null;
  createdBy: string | null;
  createdAt: string;
}

export interface PaymentAttemptRow extends PaymentAttempt {
  id: string;
  requestId: string;
  currency: string;
  startedAt: string;
}

const iso = (column: ReturnType<typeof sql>) =>
  sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
const COLUMNS = sql`r.id, r.booking_id as "bookingId", r.property_id as "propertyId", r.kind, r.label,
  r.amount_minor::float8 as "amountMinor", r.currency, r.state, r.schedule_id as "scheduleId", r.remind,
  ${iso(sql`r.sent_at`)} as "sentAt", ${iso(sql`r.seen_at`)} as "seenAt", ${iso(sql`r.reminded_at`)} as "remindedAt",
  ${iso(sql`r.told_at`)} as "toldAt", ${iso(sql`r.paid_at`)} as "paidAt", r.paid_minor::float8 as "paidMinor",
  r.created_by as "createdBy", ${iso(sql`r.created_at`)} as "createdAt"`;

/** Payment links and the tries to pay them (spec 10 §10.4c). */
export class DrizzlePaymentRequestRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  async stay(bookingId: string): Promise<StayMoney | null> {
    const [r] = await rawRows<{
      bookingId: string;
      propertyId: string;
      property: string;
      timezone: string;
      reference: string;
      channel: string | null;
      cancelled: boolean;
      currency: string;
      arrival: string;
      departure: string;
      due: string;
      paid: string;
      name_enc: string | null;
      guestLanguage: string | null;
      hasEmail: boolean;
    }>(
      this.tx,
      sql`select b.id as "bookingId", b.property_id as "propertyId", p.title as property, p.timezone,
            coalesce(b.ota_reservation_code, b.channex_booking_id) as reference, b.ota_name as channel,
            b.status = 'cancelled' as cancelled, b.currency, b.arrival_date::text as arrival,
            b.departure_date::text as departure, ${BOOKING_DUE}::bigint as due, ${PAID}::bigint as paid,
            g.name_enc, coalesce(t.guest_language, g.language) as "guestLanguage",
            g.email_enc is not null as "hasEmail"
          from booking b join property p on p.id = b.property_id
            left join guest g on g.id = b.guest_id
            left join lateral (select guest_language from message_thread where booking_id = b.id
              order by last_message_at desc nulls last limit 1) t on true
          where b.id = ${bookingId}`,
    );
    if (!r) return null;
    const { due, paid, name_enc, ...rest } = r;
    return {
      ...rest,
      openMinor: Number(due),
      paidMinor: Number(paid),
      guestFirstName: name_enc ? await this.crypto.open(name_enc) : "",
    };
  }

  async create(r: {
    bookingId: string;
    propertyId: string;
    kind: PaymentRequestKind;
    label: string | null;
    amountMinor: number | null;
    currency: string;
    scheduleId: string | null;
    remind: boolean;
    createdBy: string | null;
    createdAt: string;
  }): Promise<string> {
    const token = this.crypto.randomToken(32);
    const id = Id.next();
    await this.tx.insert(s.paymentRequest).values({
      id,
      orgId: this.orgId,
      ...r,
      tokenHash: this.crypto.sha256Hex(token),
      tokenEnc: await this.crypto.seal(token),
      updatedAt: r.createdAt,
    });
    return id;
  }

  /** `lock` keeps two payments of one link, or a payment and a withdrawal, from passing each other. */
  async get(id: string, lock = false): Promise<PaymentRequestRow | null> {
    const [r] = await rawRows<PaymentRequestRow>(
      this.tx,
      sql`select ${COLUMNS} from payment_request r where r.id = ${id} ${lock ? sql`for update` : sql``}`,
    );
    return r ?? null;
  }

  async list(bookingId: string): Promise<PaymentRequestRow[]> {
    return rawRows<PaymentRequestRow>(
      this.tx,
      sql`select ${COLUMNS} from payment_request r where r.booking_id = ${bookingId} order by r.created_at desc, r.id desc`,
    );
  }

  /** The links that nobody has paid yet, with their stay, the longest waiting first. */
  async waiting(limit = 50): Promise<
    Array<
      PaymentRequestRow & {
        reference: string;
        property: string;
        timezone: string;
        guest: string | null;
        openMinor: number;
      }
    >
  > {
    const rows = await rawRows<
      PaymentRequestRow & {
        reference: string;
        property: string;
        timezone: string;
        nameEnc: string | null;
        surnameEnc: string | null;
        due: string;
      }
    >(
      this.tx,
      sql`select ${COLUMNS}, coalesce(b.ota_reservation_code, b.channex_booking_id) as reference,
            p.title as property, p.timezone, g.name_enc as "nameEnc", g.surname_enc as "surnameEnc",
            ${BOOKING_DUE}::bigint as due
          from payment_request r join booking b on b.id = r.booking_id join property p on p.id = r.property_id
            left join guest g on g.id = b.guest_id
          where r.state = 'open' and ${BOOKING_DUE} > 0
          order by coalesce(r.sent_at, r.created_at), r.id limit ${limit}`,
    );
    const open = (sealed: string | null) => (sealed ? this.crypto.open(sealed) : "");
    return Promise.all(
      rows.map(async ({ due, nameEnc, surnameEnc, ...r }) => ({
        ...r,
        guest: `${await open(nameEnc)} ${await open(surnameEnc)}`.trim() || null,
        openMinor: Number(due),
      })),
    );
  }

  /** The one open link for the balance of a stay, or the one of an instalment. */
  async current(what: { bookingId: string } | { scheduleId: string }): Promise<string | null> {
    const [r] = await rawRows<{ id: string }>(
      this.tx,
      "scheduleId" in what
        ? sql`select id from payment_request where schedule_id = ${what.scheduleId} and state <> 'withdrawn'`
        : sql`select id from payment_request where booking_id = ${what.bookingId} and kind = 'balance' and state = 'open'`,
    );
    return r?.id ?? null;
  }

  /** Links that went out in a message, by the hash of the token in their address. */
  async markSent(tokenHashes: readonly string[], at: string): Promise<void> {
    await this.tx.execute(
      sql`update payment_request set sent_at = ${at}::timestamptz, updated_at = ${at}::timestamptz
          where sent_at is null and token_hash in (${sql.join(
            tokenHashes.map((h) => sql`${h}`),
            sql`, `,
          )})`,
    );
  }

  async token(id: string): Promise<string | null> {
    const [r] = await rawRows<{ token_enc: string }>(
      this.tx,
      sql`select token_enc from payment_request where id = ${id}`,
    );
    return r ? this.crypto.open(r.token_enc) : null;
  }

  async update(
    id: string,
    patch: Partial<{
      state: PaymentRequestState;
      remind: boolean;
      createdBy: string | null;
      sentAt: string;
      seenAt: string;
      remindedAt: string;
      toldAt: string;
      paidAt: string;
      paidMinor: number;
    }>,
  ): Promise<void> {
    await this.tx
      .update(s.paymentRequest)
      .set({ ...patch, updatedAt: sql`now()` })
      .where(sql`${s.paymentRequest.id} = ${id}`);
  }

  // ---- the tries -------------------------------------------------------------------------------

  async attempts(requestId: string): Promise<PaymentAttemptRow[]> {
    return rawRows<PaymentAttemptRow>(
      this.tx,
      sql`select id, request_id as "requestId", number, amount_minor::float8 as "amountMinor", currency, method, state,
            intent_id as "intentId", ${iso(sql`started_at`)} as "startedAt"
          from payment_attempt where request_id = ${requestId} order by number`,
    );
  }

  async begin(a: {
    requestId: string;
    number: number;
    amountMinor: number;
    currency: string;
    method: string;
    startedAt: string;
    checkAt: string;
  }): Promise<string> {
    const id = Id.next();
    await this.tx.insert(s.paymentAttempt).values({ id, orgId: this.orgId, ...a });
    return id;
  }

  async updateAttempt(
    id: string,
    patch: Partial<{
      state: PaymentAttempt["state"];
      intentId: string;
      reason: string | null;
      checkAt: string | null;
      paymentId: string;
    }>,
  ): Promise<void> {
    await this.tx
      .update(s.paymentAttempt)
      .set(patch)
      .where(sql`${s.paymentAttempt.id} = ${id}`);
  }
}

/** Payments that somebody began and did not come back from, across tenants: whose turn it is. */
export async function attemptsToCheck(
  tx: Tx,
  nowIso: string,
  limit = 100,
): Promise<Array<{ orgId: string; requestId: string }>> {
  return rawRows(
    tx,
    sql`select org_id as "orgId", request_id as "requestId" from payment_attempt
        where state = 'open' and intent_id is not null and check_at <= ${nowIso}
        order by check_at limit ${limit}`,
  );
}

/** Links that were sent and not paid, across tenants, that nobody of the team was told about. */
export async function linksToFollowUp(
  tx: Tx,
  sentBefore: string,
  limit = 500,
): Promise<Array<{ orgId: string; requestId: string; timezone: string }>> {
  return rawRows(
    tx,
    sql`select r.org_id as "orgId", r.id as "requestId", p.timezone
        from payment_request r join property p on p.id = r.property_id
        where r.state = 'open' and r.told_at is null and r.sent_at <= ${sentBefore}
        order by r.sent_at limit ${limit}`,
  );
}
