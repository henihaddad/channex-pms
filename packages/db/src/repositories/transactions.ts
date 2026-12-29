import { bookingReference, parseAmount, type Crypto } from "@pms/core";
import { sql, type SQL } from "drizzle-orm";
import { dayThere } from "../moments.js";
import { rawRows, type Tx } from "../tenant.js";
import { DrizzleJourneyRepository } from "./journey.js";
import { moneyInSql } from "./money.js";
import { DrizzleReservationRepository } from "./reservations.js";

/**
 * Every movement of money (spec 11 FIN-9; personas: `finance`, `property_manager`): what guests paid
 * and got back, expenses and owner payouts, as one list that can be narrowed and added up.
 */
export const TRANSACTION_KINDS = ["payment", "refund", "expense", "owner_payout"] as const;
export type TransactionKind = (typeof TRANSACTION_KINDS)[number];

export interface TransactionRow {
  id: string;
  kind: TransactionKind;
  /** The day it happened where the property is. */
  date: string;
  /** "card", "cash", "ota_collected", "bank_transfer"; "by_processor" for a payout. An expense has none. */
  method: string | null;
  /** Of an expense: "cleaning", "linen"… */
  category: string | null;
  /** Who: the guest, the supplier, the owner. */
  party: string | null;
  propertyTitle: string;
  /** The code the guest has; only money of a booking has one. */
  reference: string | null;
  /** What an expense was for, or the reference on a payout. */
  note: string | null;
  bookingId: string | null;
  /** Signed: money in positive, money out negative. */
  amountMinor: number;
  /**
   * What it really moved: nothing for a refund the bank would not do and for a payout that has not
   * left. A refund counts from the moment it is decided.
   */
  movedMinor: number;
  currency: string;
  state: string;
}

export interface TransactionFilter {
  kind?: TransactionKind;
  /** How it was paid: "cash", "card"… */
  method?: string;
  /** Which listings; every one when it says nothing. */
  propertyIds?: readonly string[] | null;
  /** From this day on, where the property is. */
  from?: string;
  /** Up to this day, which is not in it. */
  to?: string;
  /** A guest, a booking code, a supplier, an owner, a listing, what it was for, or an amount. */
  q?: string;
  /** Only what moved money. */
  moved?: boolean;
}

export interface TransactionSum {
  currency: string;
  /** How many there are, those that moved nothing too. */
  count: number;
  inMinor: number;
  outMinor: number;
}

export interface TransactionList {
  /** The newest first. */
  rows: TransactionRow[];
  /** What all rows of the filter add up to, in and out apart, each currency by itself. */
  sums: TransactionSum[];
  /** How many rows the filter has, whatever the limit. */
  total: number;
}

/** The three ledgers as one. */
const MOVES = sql`(
  select p.id, case when p.amount_minor < 0 then 'refund' else 'payment' end as kind,
         ${dayThere(sql`p.received_at`, sql`pr.timezone`)} as day, p.received_at as at,
         p.method, null::text as category, null::text as party, null::text as note,
         pr.id as property_id, pr.title as property, b.id as booking_id, b.ota_reservation_code as code,
         p.amount_minor as amount, ${moneyInSql()} as moved, f.currency, p.state
  from payment p join folio f on f.id = p.folio_id join property pr on pr.id = f.property_id
    left join booking b on b.id = f.booking_id
  union all
  select e.id, 'expense', e.date, e.date::timestamptz, null, e.category, e.vendor, e.description,
         pr.id, pr.title, null, null, -e.amount_minor, -e.amount_minor, e.currency, e.state
  from owner_expense e join property pr on pr.id = e.property_id
  where e.state <> 'rejected'
  union all
  select op.id, 'owner_payout', ${dayThere(sql`coalesce(op.paid_at, op.created_at)`, sql`pr.timezone`)}, coalesce(op.paid_at, op.created_at),
         case op.method when 'manual' then 'bank_transfer' else 'by_processor' end, null, o.name, op.reference, pr.id, pr.title, null, null, -op.amount_minor,
         case when op.state in ('paid', 'in_transit') then -op.amount_minor else 0 end, op.currency, op.state
  from owner_payout op join owner o on o.id = op.owner_id
    join owner_statement st on st.id = op.statement_id
    join property pr on pr.id = st.property_id
)`;

export class DrizzleTransactionRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
    private readonly crypto: Crypto,
  ) {}

  /**
   * The newest first, `limit` of them or all, with what the whole filter adds up to. Without `names`
   * nobody's name is opened: suppliers and owners are named, guests are not.
   */
  async list(
    f: TransactionFilter,
    { limit = null, names = true }: { limit?: number | null; names?: boolean } = {},
  ): Promise<TransactionList> {
    const cond = await this.where(f);
    const rows = await rawRows<
      Omit<TransactionRow, "reference" | "amountMinor" | "movedMinor"> & {
        code: string | null;
        amount: number;
        moved: number;
      }
    >(
      this.tx,
      sql`select t.id, t.kind, t.day::text as date, t.method, t.category, t.party, t.property as "propertyTitle", t.code, t.note,
                 t.booking_id as "bookingId", t.amount::bigint as amount, t.moved::bigint as moved, t.currency, t.state
          from ${MOVES} t where ${cond} order by t.day desc, t.at desc, t.id ${limit === null ? sql`` : sql`limit ${limit}`}`,
    );
    const sums = await rawRows<TransactionSum>(
      this.tx,
      sql`select t.currency, count(*)::int as count,
                 coalesce(sum(t.moved) filter (where t.moved > 0), 0)::bigint as "inMinor",
                 coalesce(-sum(t.moved) filter (where t.moved < 0), 0)::bigint as "outMinor"
          from ${MOVES} t where ${cond} group by t.currency order by count(*) desc, t.currency`,
    );
    const guests = await new DrizzleJourneyRepository(this.tx, this.orgId, this.crypto).guestNames(
      names ? [...new Set(rows.flatMap((r) => r.bookingId ?? []))] : [],
    );
    return {
      rows: rows.map(({ code, amount, moved, ...r }) => ({
        ...r,
        party: r.bookingId ? (guests.get(r.bookingId) ?? null) : r.party,
        reference: r.bookingId ? (code ?? bookingReference(r.bookingId)) : null,
        amountMinor: Number(amount),
        movedMinor: Number(moved),
      })),
      sums: sums.map((s) => ({
        ...s,
        inMinor: Number(s.inMinor),
        outMinor: Number(s.outMinor),
      })),
      total: sums.reduce((n, s) => n + s.count, 0),
    };
  }

  /** The ways money has gone here so far, the usual one first. */
  async methods(): Promise<string[]> {
    const rows = await rawRows<{ method: string }>(
      this.tx,
      sql`select t.method from ${MOVES} t where t.method is not null group by t.method order by count(*) desc, t.method`,
    );
    return rows.map((r) => r.method);
  }

  private async where(f: TransactionFilter): Promise<SQL> {
    const parts = [sql`true`];
    if (f.kind) parts.push(sql`t.kind = ${f.kind}`);
    if (f.method) parts.push(sql`t.method = ${f.method}`);
    if (f.propertyIds)
      parts.push(
        sql`t.property_id in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(f.propertyIds)}::jsonb))`,
      );
    if (f.from) parts.push(sql`t.day >= ${f.from}::date`);
    if (f.to) parts.push(sql`t.day < ${f.to}::date`);
    if (f.moved) parts.push(sql`t.moved <> 0`);
    const q = f.q?.trim();
    if (q) parts.push(await this.about(q));
    return sql.join(parts, sql` and `);
  }

  private async about(q: string): Promise<SQL> {
    const like = `%${q.replaceAll(/[\\%_]/g, String.raw`\$&`)}%`;
    const booked = await new DrizzleReservationRepository(this.tx, this.orgId, this.crypto).about(
      q,
    );
    return sql`(${sql.join(
      [
        sql`t.party ilike ${like} or t.note ilike ${like} or t.property ilike ${like}`,
        sql`t.booking_id in (select b.id from booking b where ${booked})`,
        ...(await this.amounts(q)),
      ],
      sql` or `,
    )})`;
  }

  /**
   * The amounts something typed may mean, for whoever goes through the lines of a bank account:
   * "1.200" is another number of cents in dinars than in euros.
   */
  private async amounts(q: string): Promise<SQL[]> {
    const own = await rawRows<{ currency: string }>(
      this.tx,
      sql`select currency from folio union select currency from owner_expense union select currency from owner_payout`,
    );
    return own.flatMap(({ currency }) => {
      const minor = parseAmount(q, currency);
      return minor ? [sql`(t.currency = ${currency} and abs(t.amount) = ${minor})`] : [];
    });
  }
}
