import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import {
  ASKED_AGAIN_DAYS,
  Id,
  NOBODY_KNOWS,
  type DepositHow,
  type DepositState,
  type DepositTerms,
  type PaymentMethod,
} from "@pms/core";
import * as s from "../schema/index.js";
import { dayThere, todayThere } from "../moments.js";
import { isoAt, rawRows, type Tx } from "../tenant.js";
import { nobodyCameSql } from "./absent.js";
import { ABOUT_DEPOSIT, whomToAskSql, type WhomToAsk } from "./asking.js";
import type { OwedToGuest } from "./refunds.js";

/** The damage deposit of a booking (spec 08 §8.9b), and what its stay says about it. */
export interface Deposit extends DepositTerms {
  id: string;
  bookingId: string;
  currency: string;
  state: DepositState;
  how: DepositHow | null;
  method: PaymentMethod | null;
  providerRef: string | null;
  heldAt: string | null;
  /** The last day we count on the bank to keep a hold. */
  holdsUntil: string | null;
  /** The day it goes back by itself: so many days after they leave, or the day somebody chose. */
  returnOn: string;
  damageMinor: number;
  keptMinor: number;
  paymentId: string | null;
  reason: string | null;
  lastError: string | null;
  /** What the processor calls the refund, once it went back to the card. */
  refundRef: string | null;
  settledBy: string | null;
  settledAt: string | null;
  askedAt: string | null;
  asks: number;
  /** Null when it came with the payment plan of the booking. */
  createdBy: string | null;
  createdAt: string;
  arrivalDate: string;
  departureDate: string;
  timezone: string;
  /** The stay is on: it is not cancelled, and not everybody stayed away. */
  comes: boolean;
}

/** `b` is the booking, `p` its place. */
const RETURN_ON = sql`coalesce(d.return_on, b.departure_date + d.return_days_after)`;
const COMES = sql`(b.status <> 'cancelled' and not ${nobodyCameSql()})`;
const COLUMNS = sql`d.id, d.booking_id as "bookingId", d.amount_minor as "amountMinor", d.currency,
  d.opens_days_before as "opensDaysBefore", d.return_days_after as "returnDaysAfter", d.state, d.how, d.method,
  d.provider_ref as "providerRef", ${isoAt(sql`d.held_at`)} as "heldAt", d.holds_until::text as "holdsUntil", ${RETURN_ON}::text as "returnOn",
  d.damage_minor as "damageMinor", d.kept_minor as "keptMinor", d.payment_id as "paymentId", d.reason, d.last_error as "lastError", d.refund_ref as "refundRef",
  d.settled_by as "settledBy", ${isoAt(sql`d.settled_at`)} as "settledAt", ${isoAt(sql`d.asked_at`)} as "askedAt", d.asks,
  d.created_by as "createdBy", ${isoAt(sql`d.created_at`)} as "createdAt",
  b.arrival_date::text as "arrivalDate", b.departure_date::text as "departureDate", p.timezone, ${COMES} as comes`;
const FROM = sql`from deposit d join booking b on b.id = d.booking_id join property p on p.id = b.property_id`;

/** Not over yet: it is waited for, or somebody has it. */
const LIVE: DepositState[] = ["asked", "held", "settling"];

type DepositPatch = Partial<
  Pick<
    Deposit,
    | "amountMinor"
    | "opensDaysBefore"
    | "returnDaysAfter"
    | "state"
    | "how"
    | "method"
    | "providerRef"
    | "heldAt"
    | "holdsUntil"
    | "damageMinor"
    | "keptMinor"
    | "paymentId"
    | "reason"
    | "lastError"
    | "refundRef"
    | "settledBy"
    | "settledAt"
    | "createdBy"
  > & {
    /** Null: so many days after they leave. */
    returnOn: string | null;
  }
>;

export class DrizzleDepositRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  list(bookingId: string): Promise<Deposit[]> {
    return rawRows<Deposit>(
      this.tx,
      sql`select ${COLUMNS} ${FROM} where d.booking_id = ${bookingId} order by d.created_at, d.id`,
    );
  }

  /** `lock` holds the row until the transaction ends, so that it is left once and settled once. */
  async get(id: string, lock = false): Promise<Deposit | null> {
    const [r] = await rawRows<Deposit>(
      this.tx,
      sql`select ${COLUMNS} ${FROM} where d.id = ${id} ${lock ? sql`for update of d` : sql``}`,
    );
    return r ?? null;
  }

  /** The one that is waited for or in somebody's hands, if there is one. */
  async live(bookingId: string): Promise<Deposit | null> {
    return (await this.list(bookingId)).findLast((d) => LIVE.includes(d.state)) ?? null;
  }

  /**
   * Ask for one; `createdBy` is null when the payment plan of the booking does. `already` is for one
   * that is there before it was asked for.
   */
  async ask(
    d: DepositTerms & Pick<Deposit, "bookingId" | "currency" | "createdBy" | "createdAt">,
    already: DepositPatch = {},
  ): Promise<string> {
    const id = Id.next();
    await this.tx.insert(s.deposit).values({ id, orgId: this.orgId, ...d, ...already });
    return id;
  }

  async update(id: string, patch: DepositPatch): Promise<void> {
    await this.tx.update(s.deposit).set(patch).where(eq(s.deposit.id, id));
  }

  /** `messageId`: the message that asked, where it went into a conversation and not by mail. */
  async asked(id: string, at: string, messageId: string | null = null): Promise<void> {
    await this.tx
      .update(s.deposit)
      .set({ asks: sql`${s.deposit.asks} + 1`, askedAt: at, askedIn: messageId })
      .where(eq(s.deposit.id, id));
  }

  /** One that came with a payment plan which does not hold for this stay, before anybody heard of it. */
  async takeBack(bookingId: string): Promise<void> {
    await this.tx
      .delete(s.deposit)
      .where(
        and(
          eq(s.deposit.bookingId, bookingId),
          eq(s.deposit.state, "asked"),
          eq(s.deposit.asks, 0),
          isNull(s.deposit.createdBy),
        ),
      );
  }

  /**
   * Nobody waits for the deposit of a stay that is cancelled or that nobody came to. When it is on
   * again the deposit is asked for again, unless somebody had decided that it is not needed.
   */
  async follow(bookingId: string, comes: boolean, at: string): Promise<void> {
    if (!comes) {
      await this.tx
        .update(s.deposit)
        .set({ state: "waived", settledAt: at })
        .where(and(eq(s.deposit.bookingId, bookingId), eq(s.deposit.state, "asked")));
      return;
    }
    const last = (await this.list(bookingId)).at(-1);
    if (last?.state === "waived" && last.settledBy === null)
      await this.update(last.id, { state: "asked", settledAt: null });
  }

  /** The sealed token of the page where the guest leaves it, when one was made. */
  async linkToken(id: string): Promise<string | null> {
    const [r] = await this.tx
      .select({ token: s.deposit.linkTokenEnc })
      .from(s.deposit)
      .where(eq(s.deposit.id, id));
    return r?.token ?? null;
  }

  async setLink(id: string, token: { hash: string; sealed: string }): Promise<void> {
    await this.tx
      .update(s.deposit)
      .set({ linkTokenHash: token.hash, linkTokenEnc: token.sealed })
      .where(eq(s.deposit.id, id));
  }

  /** Deposits in hand, by currency: the money of guests, which is nobody's income. */
  async inHand(): Promise<Array<{ currency: string; minor: number; n: number }>> {
    const rows = await this.tx
      .select({
        currency: s.deposit.currency,
        minor: sql<string>`sum(${s.deposit.amountMinor})`,
        n: sql<string>`count(*)`,
      })
      .from(s.deposit)
      .where(inArray(s.deposit.state, ["held", "settling"]))
      .groupBy(s.deposit.currency);
    return rows.map((r) => ({ currency: r.currency, minor: Number(r.minor), n: Number(r.n) }));
  }
}

// ---- the queues of the jobs, across tenants ------------------------------------------------------------

/** A deposit that is waited for, and what decides whose turn it is (`depositTurn`). */
export interface AwaitedDeposit extends Deposit, WhomToAsk {
  orgId: string;
  today: string;
  /** The hour of the day at the place. */
  hour: number;
  /** The guest left a card when they agreed to this deposit, and it was not tried for it yet. */
  card: boolean;
  askedOn: string | null;
  justBooked: boolean;
}

/**
 * Deposits whose days have come at their place and that nobody has left yet; one somebody is
 * leaving at this moment is left to them.
 */
export function awaitedDeposits(tx: Tx, nowIso: string): Promise<AwaitedDeposit[]> {
  const now = sql`${nowIso}::timestamptz`;
  return rawRows<AwaitedDeposit>(
    tx,
    sql`select ${COLUMNS}, d.org_id as "orgId", ${todayThere(nowIso)}::text as today,
        extract(hour from ${now} at time zone p.timezone)::int as hour,
        (d.created_by is null
          and exists (select 1 from payment_instrument pi where pi.booking_id = b.id and pi.type = 'saved_card' and pi.provider_token_ref is not null)
          and not exists (select 1 from payment_attempt a where a.deposit_id = d.id and a.source <> 'guest' and a.state <> 'open')) as card,
        ${whomToAskSql(ABOUT_DEPOSIT)},
        ${dayThere(sql`d.asked_at`)}::text as "askedOn", (d.created_by is null and d.created_at > ${now} - interval '1 day') as "justBooked"
      ${FROM}
      where d.state = 'asked' and b.arrival_date - d.opens_days_before <= ${todayThere(nowIso)} and b.arrival_date >= ${todayThere(nowIso)}
        and not exists (select 1 from payment_attempt a where a.deposit_id = d.id and a.state = 'open' and a.created_at > ${now} - interval '1 hour')
      order by b.arrival_date, d.id`,
  );
}

/** `d` was taken in cash or by transfer, and its day has come: nobody gives it back by itself. */
const IN_HAND = (today: SQL) =>
  sql`(d.state = 'held' and d.how = 'hand' and (not ${COMES} or ${RETURN_ON} <= ${today}))`;

/** Of booking `b`, a deposit somebody here has to hand back, or that would not go back to the card. */
export const DEPOSIT_TO_GIVE_BACK = (today: string) =>
  sql`exists (select 1 from deposit d where d.booking_id = b.id
    and ((d.state = 'settling' and d.last_error is not null) or ${IN_HAND(sql`${today}::date`)}))`;

/** Deposits somebody here has to hand back, the longest waiting first. */
export const depositsToHandBack = (tx: Tx, orgId: string, nowIso: string): Promise<OwedToGuest[]> =>
  rawRows<OwedToGuest>(
    tx,
    sql`select b.id as "bookingId", p.id as "propertyId", p.title as "propertyTitle", d.amount_minor as "amountMinor", d.currency
        ${FROM} where d.org_id = ${orgId} and ${IN_HAND(todayThere(nowIso))} order by ${RETURN_ON}, d.id`,
  );

/** A deposit `d` of booking `b` that was refused is young enough to be asked for again by itself. */
export const depositAskedAgain = (nowIso: string, zone?: SQL) =>
  sql`${RETURN_ON} + ${ASKED_AGAIN_DAYS}::int >= ${todayThere(nowIso, zone)}`;

/**
 * Deposits the processor has to do something about. They go back in the evening of their day, so
 * that there was time to look at the place, and at once when nobody comes. One that is decided is
 * asked for until an answer comes, and once a day for a week after the processor refused.
 */
export function depositsToSettle(
  tx: Tx,
  nowIso: string,
): Promise<Array<Pick<Deposit, "id" | "state" | "settledAt" | "lastError"> & { orgId: string }>> {
  const now = sql`${nowIso}::timestamptz`;
  return rawRows(
    tx,
    sql`select d.id, d.state, d.org_id as "orgId", d.last_error as "lastError", ${isoAt(sql`d.settled_at`)} as "settledAt" ${FROM}
      where (d.state = 'held' and d.how <> 'hand'
          and (not ${COMES} or ${RETURN_ON} + time '18:00' <= ${now} at time zone p.timezone))
        or (d.state = 'settling' and (d.last_error is null
          or (d.last_error <> ${NOBODY_KNOWS} and d.settled_at < ${now} - interval '20 hours' and ${depositAskedAgain(nowIso)})))
      order by d.settled_at nulls last, d.id`,
  );
}
