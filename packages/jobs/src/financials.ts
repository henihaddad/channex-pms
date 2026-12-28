import type { Clock, Crypto } from "@pms/core";
import {
  BOOKING_DUE,
  DrizzleOwnerRepository,
  DrizzlePaymentRequestRepository,
  rawRows,
  sql,
  todayThere,
  type Tx,
} from "@pms/db";
import { dayIn } from "@pms/core";

/**
 * Everything about money that is waiting on a person (spec 11 §11.5b).
 *
 * Composed from the repositories the owner and reservation pages already read, so a
 * figure here can never disagree with the page it links to. Nothing is computed twice:
 * the statement net is the statement's own `netDue`, and what a guest owes is `BOOKING_DUE`,
 * the one rule that the reservation list, the guest's page and a payment link go by as well.
 */

interface StatementSummary {
  id: string;
  owner: string;
  property: string;
  period: string;
  netMinor: number;
  currency: string;
}
export interface MoneyQueue {
  /** Drafts a human still has to read (STMT-4). */
  statementsToApprove: StatementSummary[];
  /** Approved and not yet sent to the owner. */
  statementsToSend: StatementSummary[];
  /** An owner is owed: a payout to start, to second-approve, that failed, or nothing recorded at all. */
  payoutsToRecord: Array<{
    id: string;
    owner: string;
    property: string;
    amountMinor: number;
    currency: string;
    state: string;
  }>;
  /** Expenses that cannot reach a statement until approved (EXP-1). */
  expensesToApprove: Array<{
    id: string;
    property: string;
    description: string;
    amountMinor: number;
    currency: string;
  }>;
  /** Direct-booking instalments the payment rules want charged today or earlier. */
  instalmentsDue: Array<{
    id: string;
    bookingId: string;
    guest: string | null;
    property: string;
    reference: string;
    dueOn: string;
    amountMinor: number;
    currency: string;
    attempts: number;
  }>;
  /** Payment links that guests were sent and did not pay yet, the longest waiting first. */
  paymentLinks: Array<{
    id: string;
    bookingId: string;
    guest: string | null;
    property: string;
    reference: string;
    /** What it is for; null is whatever is open on the bill. */
    label: string | null;
    amountMinor: number;
    currency: string;
    /** Null for a link that the team passed on by itself. */
    sentOn: string | null;
    seenOn: string | null;
  }>;
  /** Stays whose bill is still open, those who have left longest ago first. */
  unpaidFolios: Array<{
    bookingId: string;
    guest: string | null;
    property: string;
    reference: string;
    departure: string;
    currency: string;
    balanceMinor: number;
  }>;
}

const netDue = (s: { totals: Record<string, number> }): number => Number(s.totals.netDue ?? 0);
/** What is paid out for a statement: nothing when the amount moved to the next one (PAY-3). */
const payable = (s: { totals: Record<string, number> }): number =>
  Number(s.totals.payable ?? s.totals.netDue ?? 0);
const summarise = (s: {
  id: string;
  ownerName: string;
  propertyTitle: string;
  periodFrom: string;
  totals: Record<string, number>;
  currency: string;
}): StatementSummary => ({
  id: s.id,
  owner: s.ownerName,
  property: s.propertyTitle,
  period: s.periodFrom.slice(0, 7),
  netMinor: netDue(s),
  currency: s.currency,
});

/** Whose money it is: nobody recognises a guest by the code of their reservation. */
const WHOSE = sql`b.id as "bookingId", p.title as property, g.name_enc as "nameEnc", g.surname_enc as "surnameEnc",
  coalesce(b.ota_reservation_code, b.channex_booking_id) as reference`;

interface Sealed {
  nameEnc: string | null;
  surnameEnc: string | null;
}

/** The rows of a query that asks for `WHOSE`, with the guest's name in plain words. */
async function named<T extends { guest: string | null }>(
  crypto: Crypto,
  tx: Tx,
  query: ReturnType<typeof sql>,
): Promise<T[]> {
  const open = (sealed: string | null) => (sealed ? crypto.open(sealed) : "");
  const rows = await rawRows<T & Sealed>(tx, query);
  return Promise.all(
    rows.map(async ({ nameEnc, surnameEnc, ...r }) => ({
      ...(r as unknown as T),
      guest: `${await open(nameEnc)} ${await open(surnameEnc)}`.trim() || null,
    })),
  );
}

export async function moneyQueue(
  deps: { crypto: Crypto; clock: Clock },
  tx: Tx,
  orgId: string,
): Promise<MoneyQueue> {
  const owners = new DrizzleOwnerRepository(tx, orgId, deps.crypto);
  const [drafts, approved, sent, expenses, paidPayouts] = await Promise.all([
    owners.statements({ state: "draft" }),
    owners.statements({ state: "approved" }),
    owners.statements({ state: "sent" }),
    owners.listExpenses({ state: "submitted" }),
    owners.payouts({ state: "paid" }),
  ]);
  const openPayouts = (
    await Promise.all(
      ["pending", "awaiting_approval", "failed"].map((state) => owners.payouts({ state })),
    )
  ).flat();
  // a statement the owner has seen with no payout row at all is owed money just as loudly
  const settled = new Set([...paidPayouts, ...openPayouts].map((p) => p.statementId));
  return {
    statementsToApprove: drafts.map(summarise),
    statementsToSend: approved.map(summarise),
    payoutsToRecord: [
      ...openPayouts.map((p) => ({
        id: p.statementId,
        owner: p.ownerName,
        property: p.propertyTitle,
        amountMinor: p.amountMinor,
        currency: p.currency,
        state: p.state,
      })),
      ...sent
        .filter((s) => !settled.has(s.id) && payable(s) > 0)
        .map((s) => ({
          id: s.id,
          owner: s.ownerName,
          property: s.propertyTitle,
          amountMinor: payable(s),
          currency: s.currency,
          state: "unrecorded",
        })),
    ],
    expensesToApprove: expenses.map((e) => ({
      id: e.id,
      property: e.propertyTitle,
      description: e.vendor ? `${e.vendor} — ${e.description}` : e.description,
      amountMinor: e.amountMinor,
      currency: e.currency,
    })),
    instalmentsDue: await named(
      deps.crypto,
      tx,
      // the instalment's own currency, not the booking's: a rule states the amount it takes
      sql`select ps.id, ${WHOSE},
                 ps.due_on::text as "dueOn", ps.amount_minor::int as "amountMinor",
                 ps.currency, ps.attempts
          from payment_schedule ps join booking b on b.id = ps.booking_id
            join property p on p.id = b.property_id left join guest g on g.id = b.guest_id
          where ps.state = 'scheduled' and ps.amount_minor > 0 and ps.due_on <= ${todayThere(deps.clock.now().toString())}
          order by ps.due_on limit 25`,
    ),
    paymentLinks: (
      await new DrizzlePaymentRequestRepository(tx, orgId, deps.crypto).waiting(25)
    ).map((r) => ({
      id: r.id,
      bookingId: r.bookingId,
      guest: r.guest,
      property: r.property,
      reference: r.reference,
      label: r.label,
      amountMinor: Math.min(r.amountMinor ?? r.openMinor, r.openMinor),
      currency: r.currency,
      sentOn: r.sentAt && dayIn(r.sentAt, r.timezone),
      seenOn: r.seenAt && dayIn(r.seenAt, r.timezone),
    })),
    // a room is owed from the booking on, and a stay that the channel collected owes only what was charged here
    unpaidFolios: await named(
      deps.crypto,
      tx,
      sql`select * from (
            select ${WHOSE}, b.departure_date::text as departure, b.currency, ${BOOKING_DUE}::int as "balanceMinor"
            from booking b join property p on p.id = b.property_id left join guest g on g.id = b.guest_id
          ) due where "balanceMinor" > 0
          order by departure, reference limit 25`,
    ),
  };
}
