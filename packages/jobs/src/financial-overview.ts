import {
  dominantCurrency,
  Money,
  monthsEnding,
  plansInUse,
  revenueByMonth,
  shiftDate,
  sumByCurrency,
  type Clock,
  type CurrencyAmount,
  type Crypto,
  type MonthRevenue,
  type PaymentPlan,
  type PaymentProvider,
} from "@pms/core";
import {
  BOOKED_AT,
  dayThere,
  DrizzleOwnerRepository,
  DrizzlePaymentPlanRepository,
  DrizzlePropertyRepository,
  onDaysThere,
  OWED,
  owesBy,
  portfolioToday,
  rawRows,
  sql,
  type Tx,
  inTurn,
} from "@pms/db";

/**
 * The Financials overview (spec 11 §11.5b, design board "Financials"): how money is doing
 * this month, where it came from, and the money moving in and out. Every figure is read
 * from the table that owns it: revenue from the room-night facts the KPIs use, money
 * received from folio payments, balances from folios, expenses and owner payables from the
 * owner ledger. Sums are kept per currency and never added across currencies (rule 4).
 */

export interface TransactionRow {
  id: string;
  kind: "payment" | "refund" | "expense" | "owner_payout";
  /** A calendar day for expenses, the day of the instant for payments and payouts. */
  date: string;
  /** "card", "cash", "ota_collected"…; the expense category; the payout method. */
  method: string;
  /** Who: the vendor of an expense, the owner of a payout. */
  party: string | null;
  propertyTitle: string | null;
  reference: string | null;
  bookingId: string | null;
  /** Signed: money in positive, money out negative. */
  amountMinor: number;
  currency: string;
  state: string;
}

export interface BalanceDueRow {
  bookingId: string;
  reference: string;
  guest: string | null;
  propertyTitle: string;
  arrival: string;
  departure: string;
  balanceMinor: number;
  currency: string;
}

export interface FinancialOverview {
  today: string;
  month: string;
  currency: string;
  revenueMtd: CurrencyAmount[];
  /** The same days of the previous month, for "+18% vs Oct same days". */
  revenuePrevSameDays: CurrencyAmount[];
  receivedMtd: CurrencyAmount[];
  receivedCount: number;
  instalmentsScheduled: number;
  balanceDue: CurrencyAmount[];
  balanceDueCount: number;
  expensesMtd: CurrencyAmount[];
  expensesCount: number;
  ownerPayable: CurrencyAmount[];
  draftStatements: number;
  revenueByMonth: MonthRevenue[];
  transactions: TransactionRow[];
  balanceDueRows: BalanceDueRow[];
  touristTax: { amounts: CurrencyAmount[]; stays: number };
  fees: Array<{ channel: string; currency: string; commissionMinor: number }>;
}

const monthStart = (iso: string): string => `${iso.slice(0, 7)}-01`;
const nextMonth = (iso: string): string => {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  return m === 12 ? `${String(y + 1)}-01-01` : `${String(y)}-${String(m + 1).padStart(2, "0")}-01`;
};
const prevMonth = (iso: string): string => monthStart(shiftDate(monthStart(iso), -1));

/** Payments, refunds, expenses and owner payouts, newest first. */
export async function transactions(tx: Tx, limit: number): Promise<TransactionRow[]> {
  return rawRows<TransactionRow>(
    tx,
    sql`select * from (
          select p.id, case when p.amount_minor < 0 or p.state = 'refunded' then 'refund' else 'payment' end as kind,
                 ${dayThere(sql`p.received_at`, sql`pr.timezone`)}::text as date, p.method, null::text as party,
                 pr.title as "propertyTitle",
                 coalesce(b.ota_reservation_code, b.channex_booking_id) as reference,
                 b.id as "bookingId", p.amount_minor::int as "amountMinor", f.currency, p.state,
                 p.received_at as at
          from payment p join folio f on f.id = p.folio_id
            join property pr on pr.id = f.property_id
            left join booking b on b.id = f.booking_id
          union all
          select e.id, 'expense', e.date::text, e.category, e.vendor, pr.title, e.description, null,
                 -e.amount_minor::int, e.currency, e.state, e.date::timestamptz
          from owner_expense e join property pr on pr.id = e.property_id
          where e.state <> 'rejected'
          union all
          select op.id, 'owner_payout', ${dayThere(sql`coalesce(op.paid_at, op.created_at)`, sql`pr.timezone`)}::text, op.method,
                 o.name, pr.title, op.reference, null, -op.amount_minor::int, op.currency, op.state,
                 coalesce(op.paid_at, op.created_at)
          from owner_payout op join owner o on o.id = op.owner_id
            join owner_statement st on st.id = op.statement_id
            join property pr on pr.id = st.property_id
        ) t order by at desc, id limit ${limit}`,
  );
}

export async function financialOverview(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
): Promise<FinancialOverview> {
  const today = (await portfolioToday(tx, orgId, deps.clock)).toString();
  const from = monthStart(today);
  const to = nextMonth(today);
  const prevFrom = prevMonth(today);
  // "same days": the 1st up to today's day-of-month, capped at the previous month's end
  const prevTo = [shiftDate(prevFrom, Number(today.slice(8, 10))), from].sort()[0]!;
  const months = monthsEnding(today.slice(0, 7), 7);
  const [org] = await rawRows<{ currency: string }>(
    tx,
    sql`select default_currency as currency from organization where id = ${orgId}`,
  );

  const monthly = await rawRows<{
    month: string;
    channel: string;
    currency: string;
    revenueMinor: number;
  }>(
    tx,
    sql`select to_char(date, 'YYYY-MM') as month, channel, currency,
               sum(room_revenue_minor)::int as "revenueMinor"
        from fact_room_night
        where status <> 'cancelled' and date >= ${`${months[0]!}-01`} and date < ${to}
        group by 1, 2, 3`,
  );
  const prevRows = await rawRows<{ currency: string; minor: number }>(
    tx,
    sql`select currency, sum(room_revenue_minor)::int as minor from fact_room_night
        where status <> 'cancelled' and date >= ${prevFrom} and date < ${prevTo} group by 1`,
  );
  const received = await rawRows<{ currency: string; minor: number; n: number }>(
    tx,
    sql`select f.currency, sum(p.amount_minor)::int as minor, count(*)::int as n
        from payment p join folio f on f.id = p.folio_id join property pr on pr.id = f.property_id
        where p.state = 'captured' and p.amount_minor > 0
          and ${onDaysThere(sql`p.received_at`, from, to, sql`pr.timezone`)}
        group by 1`,
  );
  const [scheduled] = await rawRows<{ n: number }>(
    tx,
    sql`select count(*)::int as n from payment_schedule where state = 'scheduled'`,
  );
  const due = await rawRows<{
    bookingId: string;
    reference: string;
    nameEnc: string | null;
    surnameEnc: string | null;
    propertyTitle: string;
    arrival: string;
    departure: string;
    currency: string;
    balanceMinor: number;
  }>(
    tx,
    // the same arithmetic as the reservation list and the money queue
    sql`select b.id as "bookingId",
               coalesce(b.ota_reservation_code, b.channex_booking_id) as reference,
               g.name_enc as "nameEnc", g.surname_enc as "surnameEnc", pr.title as "propertyTitle",
               b.arrival_date::text as arrival, b.departure_date::text as departure, b.currency,
               ${OWED}::int as "balanceMinor"
        from booking b
          join property pr on pr.id = b.property_id
          left join guest g on g.id = b.guest_id
        where ${owesBy(today)}
        order by b.arrival_date desc, "balanceMinor" desc`,
  );
  const expenses = await rawRows<{ currency: string; minor: number; n: number }>(
    tx,
    sql`select currency, sum(amount_minor)::int as minor, count(*)::int as n from owner_expense
        where state <> 'rejected' and date >= ${from} and date < ${to} group by 1`,
  );
  const owners = new DrizzleOwnerRepository(tx, orgId, deps.crypto);
  const [drafts, approved] = await inTurn([
    () => owners.statements({ state: "draft" }),
    () => owners.statements({ state: "approved" }),
  ]);
  const tax = await rawRows<{ currency: string; minor: number; stays: number }>(
    tx,
    sql`select f.currency, sum(l.amount_minor)::int as minor, count(distinct f.id)::int as stays
        from folio_line l join folio f on f.id = l.folio_id
        where l.kind = 'tourist_tax' and l.date >= ${from} and l.date < ${to} group by 1`,
  );
  const fees = await rawRows<{ channel: string; currency: string; commissionMinor: number }>(
    tx,
    sql`select channel, currency, sum(commission_minor)::int as "commissionMinor"
        from fact_room_night
        where status <> 'cancelled' and date >= ${from} and date < ${to} and commission_minor <> 0
        group by 1, 2 order by 3 desc`,
  );

  const thisMonth = monthly.filter((r) => r.month === today.slice(0, 7));
  const currency = dominantCurrency(
    monthly.map((r) => ({ currency: r.currency, minor: r.revenueMinor })),
    org?.currency ?? "EUR",
  );
  const open = (v: string | null) => (v ? deps.crypto.open(v) : Promise.resolve(""));
  return {
    today,
    month: today.slice(0, 7),
    currency,
    revenueMtd: sumByCurrency(
      thisMonth.map((r) => ({ currency: r.currency, minor: r.revenueMinor })),
    ),
    revenuePrevSameDays: sumByCurrency(prevRows),
    receivedMtd: sumByCurrency(received),
    receivedCount: received.reduce((a, r) => a + r.n, 0),
    instalmentsScheduled: scheduled?.n ?? 0,
    balanceDue: sumByCurrency(due.map((d) => ({ currency: d.currency, minor: d.balanceMinor }))),
    balanceDueCount: due.length,
    expensesMtd: sumByCurrency(expenses),
    expensesCount: expenses.reduce((a, r) => a + r.n, 0),
    ownerPayable: sumByCurrency(
      [...drafts, ...approved].map((s) => ({
        currency: s.currency,
        minor: Number(s.totals.payable ?? s.totals.netDue ?? 0),
      })),
    ),
    draftStatements: drafts.length,
    revenueByMonth: revenueByMonth(monthly, months, currency),
    transactions: await transactions(tx, 8),
    balanceDueRows: await Promise.all(
      due.slice(0, 5).map(async (d) => {
        const name = await open(d.nameEnc);
        const surname = await open(d.surnameEnc);
        return {
          bookingId: d.bookingId,
          reference: d.reference,
          guest: name ? `${name} ${surname}`.trim() : null,
          propertyTitle: d.propertyTitle,
          arrival: d.arrival,
          departure: d.departure,
          balanceMinor: d.balanceMinor,
          currency: d.currency,
        };
      }),
    ),
    touristTax: {
      amounts: sumByCurrency(tax),
      stays: tax.reduce((a, r) => a + r.stays, 0),
    },
    fees,
  };
}

export interface GuestPaymentStats {
  /** Paid by card in the last 30 days, on the booking page or a page of the guest's own. */
  online: CurrencyAmount[];
  onlineCount: number;
  /** Stays whose guest should have paid by now. */
  late: CurrencyAmount[];
  lateCount: number;
  /** Damage deposits in hand. */
  held: CurrencyAmount[];
  heldCount: number;
  refunds: CurrencyAmount[];
  refundsCount: number;
}

type Sum = { currency: string; minor: number; n: number };
const countOf = (rows: readonly Sum[]): number => rows.reduce((a, r) => a + r.n, 0);

/** The four tiles above the payment plans: what came in online, what is late, held and given back. */
export async function guestPaymentStats(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
): Promise<GuestPaymentStats> {
  const since = sql`${deps.clock.now().toString()}::timestamptz - interval '30 days'`;
  const today = (await portfolioToday(tx, orgId, deps.clock)).toString();
  const online = await rawRows<Sum>(
    tx,
    sql`select f.currency, sum(p.amount_minor)::float8 as minor, count(*)::int as n
        from payment p join folio f on f.id = p.folio_id
        where p.state = 'captured' and p.amount_minor > 0 and p.provider_ref is not null
          and p.received_at >= ${since} group by 1`,
  );
  // what the reservation list calls owed, or an amount that was asked for and has not come
  const late = await rawRows<Sum>(
    tx,
    sql`select currency, sum(minor)::float8 as minor, count(*)::int as n from (
          select b.currency, greatest(case when ${owesBy(today)} then ${OWED} else 0 end, coalesce((
            select sum(ps.amount_minor) from payment_schedule ps
              where ps.booking_id = b.id and ps.state = 'scheduled' and ps.due_on < ${today}::date), 0)) as minor
          from booking b) x
        where minor > 0 group by 1`,
  );
  const held = await rawRows<Sum>(
    tx,
    sql`select f.currency, sum(p.amount_minor)::float8 as minor, count(*)::int as n
        from payment p join folio f on f.id = p.folio_id where p.state = 'held' group by 1`,
  );
  const refunds = await rawRows<Sum>(
    tx,
    sql`select f.currency, sum(-p.amount_minor)::float8 as minor, count(*)::int as n
        from payment p join folio f on f.id = p.folio_id
        where p.amount_minor < 0 and p.state = 'refunded' and p.received_at >= ${since} group by 1`,
  );
  return {
    online: sumByCurrency(online),
    onlineCount: countOf(online),
    late: sumByCurrency(late),
    lateCount: countOf(late),
    held: sumByCurrency(held),
    heldCount: countOf(held),
    refunds: sumByCurrency(refunds),
    refundsCount: countOf(refunds),
  };
}

export interface PaymentPlansView {
  /** A usual stay here, for the example in the editor: a price without small change. */
  usual: { totalMinor: number; nights: number; leadDays: number };
  /** `used`: the listings whose bookings really follow it, on one channel at least. */
  plans: Array<PaymentPlan & { used: number }>;
  properties: Array<{ id: string; title: string; currency: string }>;
  currency: string;
  stats: GuestPaymentStats;
  processor: {
    /** `stripe`, `whop`, `fake`; `unconfigured` when no card can be charged. */
    kind: string;
    /** It can keep a card for the later payments. */
    keeps: boolean;
    /** It can block an amount without taking it. */
    holds: boolean;
    /** The card is typed on its own page, not on ours. */
    redirect: boolean;
  };
  /** Guests are written to by themselves when something falls due. */
  reminders: boolean;
  howToPay: string | null;
}

/** The middle of what was booked in this currency lately, or a week in summer for a new account. */
async function usualStay(
  tx: Tx,
  currency: string,
  nowIso: string,
): Promise<PaymentPlansView["usual"]> {
  const [r] = await rawRows<Record<"total" | "nights" | "lead", number | null>>(
    tx,
    sql`select percentile_disc(0.5) within group (order by b.total_amount_minor)::float8 as total,
          percentile_disc(0.5) within group (order by b.departure_date - b.arrival_date)::int as nights,
          percentile_disc(0.5) within group (order by greatest(b.arrival_date - ${dayThere(BOOKED_AT)}, 0))::int as lead
        from booking b join property p on p.id = b.property_id
        where b.currency = ${currency} and b.status <> 'cancelled' and b.total_amount_minor > 0
          and b.created_at > ${nowIso}::timestamptz - interval '180 days'`,
  );
  if (!r?.total)
    return { totalMinor: Money.fromUnits(1000, currency).minor, nights: 7, leadDays: 60 };
  // two leading digits: 1,247.80 reads as 1,200
  const step = 10 ** Math.max(0, String(Math.trunc(r.total)).length - 2);
  return {
    totalMinor: Math.round(r.total / step) * step,
    nights: Math.max(1, r.nights ?? 1),
    // far enough ahead that every part of a plan shows
    leadDays: Math.max(r.lead ?? 0, 45),
  };
}

/** The payment plans page (spec 10 §10.4c): the plans, what they did, and what cards can do here. */
export async function paymentPlansView(
  deps: { clock: Clock; payments: PaymentProvider },
  tx: Tx,
  orgId: string,
): Promise<PaymentPlansView> {
  const repo = new DrizzlePaymentPlanRepository(tx, orgId);
  const [org] = await rawRows<{ currency: string }>(
    tx,
    sql`select default_currency as currency from organization where id = ${orgId}`,
  );
  const currency = org?.currency ?? "EUR";
  const properties = (await new DrizzlePropertyRepository(tx, orgId).list()).map((p) => ({
    id: p.id,
    title: p.title,
    currency: p.currency,
  }));
  const plans = await repo.list();
  const used = plansInUse(plans, properties);
  const { payments } = deps;
  return {
    plans: plans.map((p) => ({ ...p, used: used.get(p.id) ?? 0 })),
    properties,
    currency,
    usual: await usualStay(tx, currency, deps.clock.now().toString()),
    stats: await guestPaymentStats(deps, tx, orgId),
    processor: {
      kind: payments.kind,
      keeps: payments.keepsCards === true && "keepCard" in payments && "chargeSaved" in payments,
      holds: "release" in payments,
      redirect: payments.checkout === "redirect",
    },
    reminders: await repo.reminders(),
    howToPay: await repo.howToPay(),
  };
}
