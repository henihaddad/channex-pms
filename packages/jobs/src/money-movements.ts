import { csvLine, Money, type Crypto } from "@pms/core";
import { dayThere, rawRows, sql, type Tx } from "@pms/db";

/**
 * Money in and out in one list (spec 11 §11.5b, FIN-6): what guests paid and got back, what was
 * spent and what owners were paid. Somebody who closes a month asks for one month, one home or one
 * kind of it, for its sums, and for a file their accountant can open.
 */

export const MOVEMENT_KINDS = ["payment", "refund", "expense", "owner_payout"] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];

export interface TransactionRow {
  id: string;
  kind: MovementKind;
  /** A calendar day for expenses, the day of the instant for payments and payouts. */
  date: string;
  /** "card", "cash", "ota_collected"…; the expense category; the payout method. */
  method: string;
  /** Who: the vendor of an expense, the owner of a payout. */
  party: string | null;
  /** Whose stay a payment or a refund belongs to. */
  guest: string | null;
  propertyTitle: string | null;
  reference: string | null;
  bookingId: string | null;
  /** Signed: money in positive, money out negative. */
  amountMinor: number;
  currency: string;
  state: string;
}

export interface MovementFilter {
  kind?: MovementKind | null;
  propertyId?: string | null;
  /** "2026-12" */
  month?: string | null;
}

/** What came in and went out, per currency; never added across currencies (rule 4). */
export interface MovementTotals {
  currency: string;
  inMinor: number;
  outMinor: number;
}

export interface MovementPage {
  rows: TransactionRow[];
  /** Where the next page begins; null at the end. */
  next: string | null;
  /** All movements the filter leaves, on every page. */
  count: number;
  totals: MovementTotals[];
}

const THERE = sql`pr.timezone`;

/**
 * `moved`: a deposit that is only held and a payout that failed have moved nothing yet. Days are
 * those at the listing, which is where a bank statement or a cash book of it is kept.
 */
const MOVEMENTS = sql`(
  select p.id, case when p.amount_minor < 0 or p.state = 'refunded' then 'refund' else 'payment' end as kind,
         ${dayThere(sql`p.received_at`, THERE)}::text as date, p.method, null::text as party,
         g.name_enc as "nameEnc", g.surname_enc as "surnameEnc",
         pr.id as "propertyId", pr.title as "propertyTitle",
         coalesce(b.ota_reservation_code, b.channex_booking_id) as reference,
         b.id as "bookingId", p.amount_minor as minor, f.currency, p.state,
         p.received_at as at, p.state in ('captured', 'refunded') as moved
  from payment p join folio f on f.id = p.folio_id
    join property pr on pr.id = f.property_id
    left join booking b on b.id = f.booking_id
    left join guest g on g.id = b.guest_id
  union all
  select e.id, 'expense', e.date::text, e.category, e.vendor, null, null, pr.id, pr.title,
         e.description, null, -e.amount_minor, e.currency, e.state, e.date::timestamp at time zone ${THERE}, true
  from owner_expense e join property pr on pr.id = e.property_id
  where e.state <> 'rejected'
  union all
  select op.id, 'owner_payout', ${dayThere(sql`coalesce(op.paid_at, op.created_at)`, THERE)}::text, op.method,
         o.name, null, null, pr.id, pr.title, op.reference, null, -op.amount_minor, op.currency,
         op.state, coalesce(op.paid_at, op.created_at), op.state = 'paid'
  from owner_payout op join owner o on o.id = op.owner_id
    join owner_statement st on st.id = op.statement_id
    join property pr on pr.id = st.property_id
) m`;

function matching(f: MovementFilter) {
  const where = [sql`true`];
  if (f.kind) where.push(sql`m.kind = ${f.kind}`);
  if (f.propertyId) where.push(sql`m."propertyId" = ${f.propertyId}`);
  if (f.month) where.push(sql`left(m.date, 7) = ${f.month}`);
  return where;
}

type Raw = Omit<TransactionRow, "amountMinor" | "guest"> & {
  minor: string | number;
  nameEnc: string | null;
  surnameEnc: string | null;
  at: string;
};

/** Newest first. `after` is the place where the page before ended. */
async function read(
  deps: { crypto: Crypto },
  tx: Tx,
  f: MovementFilter,
  page: { limit: number; after?: { at: string; id: string } | null },
): Promise<Array<TransactionRow & { at: string }>> {
  const where = matching(f);
  if (page.after)
    where.push(
      sql`(m.at < ${page.after.at}::timestamptz or (m.at = ${page.after.at}::timestamptz and m.id > ${page.after.id}))`,
    );
  const rows = await rawRows<Raw>(
    tx,
    sql`select m.id, m.kind, m.date, m.method, m.party, m."nameEnc", m."surnameEnc", m."propertyTitle",
          m.reference, m."bookingId", m.minor, m.currency, m.state, m.at::text as at
        from ${MOVEMENTS} where ${sql.join(where, sql` and `)}
        order by m.at desc, m.id limit ${page.limit}`,
  );
  const open = (sealed: string | null) => (sealed ? deps.crypto.open(sealed) : "");
  return Promise.all(
    rows.map(async ({ minor, nameEnc, surnameEnc, ...r }) => ({
      ...r,
      guest: `${await open(nameEnc)} ${await open(surnameEnc)}`.trim() || null,
      amountMinor: Number(minor),
    })),
  );
}

/** The newest movements, for the overview. */
export async function transactions(
  deps: { crypto: Crypto },
  tx: Tx,
  limit: number,
): Promise<TransactionRow[]> {
  return (await read(deps, tx, {}, { limit })).map(({ at: _, ...row }) => row);
}

const PAGE = 50;
const place = (cursor: string | null | undefined): { at: string; id: string } | null => {
  const [at, id] = (cursor ?? "").split("~");
  return at && id && !Number.isNaN(Date.parse(at)) && /^[0-9a-f-]{36}$/i.test(id)
    ? { at, id }
    : null;
};

export async function movementPage(
  deps: { crypto: Crypto },
  tx: Tx,
  f: MovementFilter & { after?: string | null },
): Promise<MovementPage> {
  const found = await read(deps, tx, f, { limit: PAGE + 1, after: place(f.after) });
  const last = found.length > PAGE ? found[PAGE - 1] : undefined;
  const sums = await rawRows<{ currency: string; n: number; inn: string; out: string }>(
    tx,
    sql`select m.currency, count(*)::int as n,
          coalesce(sum(m.minor) filter (where m.moved and m.minor > 0), 0) as inn,
          coalesce(-sum(m.minor) filter (where m.moved and m.minor < 0), 0) as out
        from ${MOVEMENTS} where ${sql.join(matching(f), sql` and `)}
        group by m.currency order by n desc, m.currency`,
  );
  return {
    rows: found.slice(0, PAGE).map(({ at: _, ...row }) => row),
    next: last ? `${last.at}~${last.id}` : null,
    count: sums.reduce((n, s) => n + s.n, 0),
    totals: sums.map((s) => ({
      currency: s.currency,
      inMinor: Number(s.inn),
      outMinor: Number(s.out),
    })),
  };
}

/** What a month-end needs at most; a file cut off without a word would be a wrong one. */
export const MOVEMENTS_IN_A_FILE = 10_000;

/** The same list as a file: one line per movement, amounts signed and with a decimal point. */
export async function movementsCsv(
  deps: { crypto: Crypto },
  tx: Tx,
  f: MovementFilter,
): Promise<string> {
  const rows = await read(deps, tx, f, { limit: MOVEMENTS_IN_A_FILE });
  return [
    "date,type,method,party,guest,property,reference,amount,currency,state",
    ...rows.map((r) =>
      csvLine([
        r.date,
        r.kind,
        r.method,
        r.party,
        r.guest,
        r.propertyTitle,
        r.reference,
        Money.of(r.amountMinor, r.currency).toDecimalString(),
        r.currency,
        r.state,
      ]),
    ),
  ].join("\n");
}
