import type { Crypto } from "@pms/core";
import { countsForSql, DrizzleReservationRepository, rawRows, sql, type Tx } from "@pms/db";

/**
 * Every movement of money (spec 11 §11.5b; persona: bookkeeper, host): what guests paid and got
 * back, expenses and owner payouts, in one list that can be narrowed and added up.
 */

export const TRANSACTION_KINDS = ["payment", "refund", "expense", "owner_payout"] as const;
export type TransactionKind = (typeof TRANSACTION_KINDS)[number];

export interface TransactionRow {
  id: string;
  kind: TransactionKind;
  /** The day it happened where the property is. */
  date: string;
  /** "card", "cash", "ota_collected"…; the expense category; the payout method. */
  method: string;
  /** Who: the guest, the vendor of an expense, the owner of a payout. */
  party: string | null;
  propertyTitle: string | null;
  /** The booking's code, what was bought, the reference on a payout. */
  reference: string | null;
  bookingId: string | null;
  /** Signed: money in positive, money out negative. */
  amountMinor: number;
  currency: string;
  state: string;
}

export interface TransactionFilter {
  kind?: TransactionKind;
  propertyId?: string;
  /** "2026-12"; without it, from the beginning. */
  month?: string;
  /** A booking code, a guest, a vendor, an owner or a listing. */
  q?: string;
  limit: number;
}

export interface TransactionList {
  rows: TransactionRow[];
  total: number;
  /** What moved, in and out apart and each currency by itself: nothing refused, blocked or on its way. */
  sums: Array<{ currency: string; inMinor: number; outMinor: number }>;
}

/** The three ledgers as one: `counted` is what each row really moved. */
const MOVES = sql`(
  select p.id, case when p.amount_minor < 0 or p.state = 'refunded' then 'refund' else 'payment' end as kind,
         (p.received_at at time zone pr.timezone)::date as day, p.method, null::text as party,
         pr.id as property_id, pr.title as "propertyTitle",
         coalesce(b.ota_reservation_code, b.channex_booking_id) as reference, b.id as "bookingId",
         p.amount_minor as amount, ${countsForSql("p")} as counted, f.currency, p.state, p.received_at as at
  from payment p join folio f on f.id = p.folio_id
    join property pr on pr.id = f.property_id
    left join booking b on b.id = f.booking_id
  union all
  select e.id, 'expense', e.date, e.category, e.vendor, pr.id, pr.title, e.description, null,
         -e.amount_minor, -e.amount_minor, e.currency, e.state, e.date::timestamptz
  from owner_expense e join property pr on pr.id = e.property_id
  where e.state <> 'rejected'
  union all
  select op.id, 'owner_payout', (coalesce(op.paid_at, op.created_at) at time zone pr.timezone)::date,
         op.method, o.name, pr.id, pr.title, op.reference, null, -op.amount_minor,
         case when op.state in ('paid', 'in_transit') then -op.amount_minor else 0 end, op.currency, op.state,
         coalesce(op.paid_at, op.created_at)
  from owner_payout op join owner o on o.id = op.owner_id
    join owner_statement st on st.id = op.statement_id
    join property pr on pr.id = st.property_id
)`;

const where = (f: Omit<TransactionFilter, "limit">) => {
  const parts = [sql`true`];
  if (f.kind) parts.push(sql`t.kind = ${f.kind}`);
  if (f.propertyId) parts.push(sql`t.property_id = ${f.propertyId}`);
  if (f.month) {
    const first = `${f.month}-01`;
    parts.push(
      sql`t.day >= ${first}::date and t.day < (${first}::date + interval '1 month')::date`,
    );
  }
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, "\\$&")}%`;
    parts.push(
      sql`(t.reference ilike ${like} or t.party ilike ${like} or t."propertyTitle" ilike ${like}
        or exists (select 1 from booking_room br where br.booking_id = t."bookingId" and br.guest_names::text ilike ${like}))`,
    );
  }
  return sql.join(parts, sql` and `);
};

/** The newest first, with what the whole filter adds up to. */
export async function transactions(
  deps: { crypto: Crypto },
  tx: Tx,
  orgId: string,
  f: TransactionFilter,
): Promise<TransactionList> {
  const cond = where(f);
  const rows = await rawRows<TransactionRow>(
    tx,
    sql`select t.id, t.kind, t.day::text as date, t.method, t.party, t."propertyTitle", t.reference,
               t."bookingId", t.amount::float8 as "amountMinor", t.currency, t.state
        from ${MOVES} t where ${cond} order by t.at desc, t.id limit ${f.limit}`,
  );
  const sums = await rawRows<TransactionList["sums"][number] & { n: number }>(
    tx,
    sql`select t.currency, count(*)::int as n,
               coalesce(sum(t.counted) filter (where t.counted > 0), 0)::float8 as "inMinor",
               coalesce(-sum(t.counted) filter (where t.counted < 0), 0)::float8 as "outMinor"
        from ${MOVES} t where ${cond} group by t.currency order by count(*) desc, t.currency`,
  );
  const names = await new DrizzleReservationRepository(tx, orgId, deps.crypto).shortNames([
    ...new Set(rows.flatMap((r) => (r.bookingId ? [r.bookingId] : []))),
  ]);
  return {
    rows: rows.map((r) => ({
      ...r,
      party: (r.bookingId ? names.get(r.bookingId)?.short : null) ?? r.party,
    })),
    total: sums.reduce((n, s) => n + s.n, 0),
    sums: sums.map(({ currency, inMinor, outMinor }) => ({ currency, inMinor, outMinor })),
  };
}
