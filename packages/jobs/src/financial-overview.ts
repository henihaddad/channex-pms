import {
  dominantCurrency,
  Money,
  monthsEnding,
  revenueByMonth,
  shiftDate,
  stayMoney,
  sumByCurrency,
  type Clock,
  type CurrencyAmount,
  type Crypto,
  type MonthRevenue,
  plansInUse,
  type PaymentPlan,
  type PaymentProvider,
  byText,
} from "@pms/core";
import {
  DrizzleOwnerRepository,
  DrizzlePaymentPlanRepository,
  DrizzlePropertyRepository,
  rawRows,
  sql,
  type Tx,
} from "@pms/db";
import { moneyRepo } from "./guest-money/shared.js";
import { paymentsFor } from "./sample/sandbox.js";
import { transactions, type TransactionRow } from "./transactions.js";

/**
 * The Financials overview (spec 11 §11.5b, design board "Financials"): how money is doing
 * this month, where it came from, and the money moving in and out. Every figure is read
 * from the table that owns it: revenue from the room-night facts the KPIs use, money
 * received from folio payments, what guests owe from the one definition every other screen uses
 * (`stayMoney`), expenses and owner payables from the owner ledger. Sums are kept per currency and never added across currencies (rule 4).
 */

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

export async function financialOverview(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
): Promise<FinancialOverview> {
  const today = deps.clock.today("UTC").toString();
  const from = monthStart(today);
  const to = nextMonth(today);
  const prevFrom = prevMonth(today);
  // "same days": the 1st up to today's day-of-month, capped at the previous month's end
  const prevTo = [shiftDate(prevFrom, Number(today.slice(8, 10))), from].sort(byText)[0]!;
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
               sum(room_revenue_minor)::bigint as "revenueMinor"
        from fact_room_night
        where status = 'confirmed' and date >= ${`${months[0]!}-01`} and date < ${to}
        group by 1, 2, 3`,
  );
  const prevRows = await rawRows<{ currency: string; minor: number }>(
    tx,
    sql`select currency, sum(room_revenue_minor)::bigint as minor from fact_room_night
        where status = 'confirmed' and date >= ${prevFrom} and date < ${prevTo} group by 1`,
  );
  const received = await rawRows<{ currency: string; minor: number; n: number }>(
    tx,
    sql`select f.currency, sum(p.amount_minor)::bigint as minor, count(*)::int as n
        from payment p join folio f on f.id = p.folio_id
        where p.state = 'captured' and p.amount_minor > 0 and p.received_at >= ${from}::date
          and p.received_at < ${to}::date
        group by 1`,
  );
  const [scheduled] = await rawRows<{ n: number }>(
    tx,
    sql`select count(*)::int as n from payment_schedule where state = 'scheduled'`,
  );
  // what guests should have paid by now: the amount the reservation, the guest's page and the
  // message to the guest say too
  const due = (await moneyRepo(tx, orgId).owing(deps.clock.now().toString())).map((stay) => ({
    currency: stay.currency,
    minor: stayMoney(stay, stay.today).owed.nowMinor,
  }));
  const expenses = await rawRows<{ currency: string; minor: number; n: number }>(
    tx,
    sql`select currency, sum(amount_minor)::bigint as minor, count(*)::int as n from owner_expense
        where state <> 'rejected' and date >= ${from} and date < ${to} group by 1`,
  );
  const owners = new DrizzleOwnerRepository(tx, orgId, deps.crypto);
  const drafts = await owners.statements({ state: "draft" });
  const approved = await owners.statements({ state: "approved" });
  const tax = await rawRows<{ currency: string; minor: number; stays: number }>(
    tx,
    sql`select f.currency, sum(l.amount_minor)::bigint as minor, count(distinct f.id)::int as stays
        from folio_line l join folio f on f.id = l.folio_id
        where l.kind = 'tourist_tax' and l.date >= ${from} and l.date < ${to} group by 1`,
  );
  const fees = await rawRows<{ channel: string; currency: string; commissionMinor: number }>(
    tx,
    sql`select channel, currency, sum(commission_minor)::bigint as "commissionMinor"
        from fact_room_night
        where status = 'confirmed' and date >= ${from} and date < ${to} and commission_minor <> 0
        group by 1, 2 order by 3 desc`,
  );

  const thisMonth = monthly.filter((r) => r.month === today.slice(0, 7));
  const currency = dominantCurrency(
    monthly.map((r) => ({ currency: r.currency, minor: r.revenueMinor })),
    org?.currency ?? "EUR",
  );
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
    balanceDue: sumByCurrency(due),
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
    transactions: (await transactions(deps, tx, orgId, { limit: 8 })).rows,
    touristTax: {
      amounts: sumByCurrency(tax),
      stays: tax.reduce((a, r) => a + r.stays, 0),
    },
    fees,
  };
}

export interface GuestPaymentStats {
  /** Paid by card in the last 30 days, on the booking page or the guest's own page. */
  online: CurrencyAmount[];
  onlineCount: number;
  /** Stays that should have paid by now. */
  late: CurrencyAmount[];
  lateCount: number;
  /** Damage deposits in hand. */
  held: CurrencyAmount[];
  heldCount: number;
  refunds: CurrencyAmount[];
  refundsCount: number;
}

/** The four tiles above the payment plans: what came in online, what is late, held and given back. */
export async function guestPaymentStats(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
): Promise<GuestPaymentStats> {
  const since = shiftDate(deps.clock.today("UTC").toString(), -30);
  type Sum = { currency: string; minor: number; n: number };
  const count = (rows: Sum[]) => rows.reduce((a, r) => a + r.n, 0);
  const online = await rawRows<Sum>(
    tx,
    sql`select f.currency, sum(p.amount_minor)::bigint as minor, count(*)::int as n
        from payment p join folio f on f.id = p.folio_id
        where p.state = 'captured' and p.amount_minor > 0 and p.provider_ref is not null
          and p.received_at >= ${since}::date group by 1`,
  );
  const held = await rawRows<Sum>(
    tx,
    sql`select currency, sum(amount_minor)::bigint as minor, count(*)::int as n
        from deposit where state in ('held', 'settling') group by 1`,
  );
  const refunds = await rawRows<Sum>(
    tx,
    sql`select f.currency, sum(-p.amount_minor)::bigint as minor, count(*)::int as n
        from payment p join folio f on f.id = p.folio_id
        where p.amount_minor < 0 and p.state in ('refunded', 'refunding') and p.received_at >= ${since}::date
        group by 1`,
  );
  const late = (await moneyRepo(tx, orgId).owing(deps.clock.now().toString())).map((stay) => ({
    currency: stay.currency,
    minor: stayMoney(stay, stay.today).owed.nowMinor,
  }));
  return {
    online: sumByCurrency(online),
    onlineCount: count(online),
    late: sumByCurrency(late),
    lateCount: late.length,
    held: sumByCurrency(held),
    heldCount: count(held),
    refunds: sumByCurrency(refunds),
    refundsCount: count(refunds),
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
    /** `stripe`, `whop`, `sample`, `fake`; `unconfigured` when no card can be charged. */
    kind: string;
    /** It can keep a card for the later payments. */
    keeps: boolean;
    /** It can block an amount without taking it. */
    holds: boolean;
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
    sql`select percentile_disc(0.5) within group (order by total_amount_minor)::float8 as total,
          percentile_disc(0.5) within group (order by departure_date - arrival_date)::int as nights,
          percentile_disc(0.5) within group (order by greatest(arrival_date - created_at::date, 0))::int as lead
        from booking where currency = ${currency} and status <> 'cancelled' and total_amount_minor > 0
          and created_at > ${nowIso}::timestamptz - interval '180 days'`,
  );
  if (!r?.total) {
    const unit = 10 ** Money.exponent(currency);
    return { totalMinor: 1000 * unit, nights: 7, leadDays: 60 };
  }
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
  const plans = new DrizzlePaymentPlanRepository(tx, orgId);
  const [org] = await rawRows<{ currency: string }>(
    tx,
    sql`select default_currency as currency from organization where id = ${orgId}`,
  );
  const provider = await paymentsFor(tx, orgId, deps.payments);
  const properties = (await new DrizzlePropertyRepository(tx, orgId).list()).map((p) => ({
    id: p.id,
    title: p.title,
    currency: p.currency,
  }));
  const list = await plans.list();
  const used = plansInUse(list, properties);
  return {
    plans: list.map((p) => ({ ...p, used: used.get(p.id) ?? 0 })),
    properties,
    currency: org?.currency ?? "EUR",
    usual: await usualStay(tx, org?.currency ?? "EUR", deps.clock.now().toString()),
    stats: await guestPaymentStats(deps, tx, orgId),
    processor: {
      kind: provider.kind,
      keeps: Boolean(provider.chargeKept),
      holds: Boolean(provider.release),
    },
    reminders: await plans.reminders(),
    howToPay: await plans.howToPay(),
  };
}
