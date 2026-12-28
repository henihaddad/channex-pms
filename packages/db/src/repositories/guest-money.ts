import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  cardName,
  Id,
  sameChannel,
  stayMoney,
  type AgreedInstalment,
  type CollectionHistory,
  type DepositHow,
  type DepositState,
  type Instalment,
  type KeptCard,
  type Payment,
  type PaymentMethod,
  type StayMoneyFacts,
} from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, uuids, type Tx } from "../tenant.js";
import { nobodyCameSql } from "./absent.js";
import {
  balanceSql,
  depositWaitsSql,
  otherChargesSql,
  paidSql,
  roomChargesSql,
  unusedSql,
} from "./booking-money.js";

/** A stay's money as stored, with what a message or a list says next to it. */
export interface StayFacts extends StayMoneyFacts {
  bookingId: string;
  propertyId: string;
  propertyTitle: string;
  timezone: string;
  /** Today where the property is. */
  today: string;
  reference: string;
  otaName: string | null;
  departure: string;
  guestId: string | null;
  /** The guest was forgotten: nobody can write to them any more (GST-6). */
  forgotten: boolean;
}

export interface PaymentRow extends Payment {
  folioId: string;
  createdBy: string | null;
}

export interface AttemptRow {
  id: string;
  bookingId: string;
  purpose: "stay" | "deposit";
  depositId: string | null;
  amountMinor: number;
  currency: string;
  provider: string;
  intentRef: string | null;
  nextAction: string | null;
  state: "open" | "paid" | "failed" | "dropped";
  failure: string | null;
  source: "guest" | "auto" | "staff";
  keepCard: boolean;
  createdBy: string | null;
  createdAt: string;
}

export interface KeptCardRow {
  id: string;
  provider: string;
  customerRef: string;
  methodRef: string;
  label: string;
  expiry: string | null;
  consentAt: string | null;
}

export interface DepositRow {
  id: string;
  bookingId: string;
  amountMinor: number;
  currency: string;
  opensDaysBefore: number;
  returnDaysAfter: number;
  state: DepositState;
  how: DepositHow | null;
  providerRef: string | null;
  heldAt: string | null;
  returnOn: string | null;
  keptMinor: number;
  damageMinor: number;
  reason: string | null;
  lastError: string | null;
  settledBy: string | null;
  settledAt: string | null;
  createdAt: string;
}

interface FactsRow {
  bookingId: string;
  propertyId: string;
  propertyTitle: string;
  timezone: string;
  today: string;
  reference: string;
  otaName: string | null;
  status: string;
  paymentCollect: string | null;
  currency: string;
  arrival: string;
  departure: string;
  bookedOn: string;
  totalMinor: number;
  unusedMinor: number;
  roomChargesMinor: number;
  otherChargesMinor: number;
  paidMinor: number;
  nobodyCame: boolean;
  guestId: string | null;
  forgotten: boolean;
}

const toAttempt = (r: typeof s.paymentAttempt.$inferSelect): AttemptRow => ({
  id: r.id,
  bookingId: r.bookingId,
  purpose: r.purpose as AttemptRow["purpose"],
  depositId: r.depositId,
  amountMinor: r.amountMinor,
  currency: r.currency,
  provider: r.provider,
  intentRef: r.intentRef,
  nextAction: r.nextAction,
  state: r.state as AttemptRow["state"],
  failure: r.failure,
  source: r.source as AttemptRow["source"],
  keepCard: r.keepCard,
  createdBy: r.createdBy,
  createdAt: r.createdAt,
});

const toDeposit = (r: typeof s.deposit.$inferSelect): DepositRow => ({
  id: r.id,
  bookingId: r.bookingId,
  amountMinor: r.amountMinor,
  currency: r.currency,
  opensDaysBefore: r.opensDaysBefore,
  returnDaysAfter: r.returnDaysAfter,
  state: r.state as DepositState,
  how: r.how as DepositHow | null,
  providerRef: r.providerRef,
  heldAt: r.heldAt,
  returnOn: r.returnOn,
  keptMinor: r.keptMinor,
  damageMinor: r.damageMinor,
  reason: r.reason,
  lastError: r.lastError,
  settledBy: r.settledBy,
  settledAt: r.settledAt,
  createdAt: r.createdAt,
});

/**
 * What a stay costs, what was paid, what is agreed and what was tried (spec 08 §8.9, §8.9b; spec 10
 * §10.4c, §10.4d). Every caller gets the same facts and hands them to core's `stayMoney`.
 */
export class DrizzleGuestMoneyRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  // ---- what is owed ---------------------------------------------------------------------------

  private async read(where: ReturnType<typeof sql>, nowIso: string): Promise<StayFacts[]> {
    const rows = await rawRows<FactsRow>(
      this.tx,
      sql`select b.id as "bookingId", b.property_id as "propertyId", p.title as "propertyTitle",
            p.timezone, (${nowIso}::timestamptz at time zone p.timezone)::date::text as today,
            coalesce(b.ota_reservation_code, b.channex_booking_id) as reference, b.ota_name as "otaName",
            b.status, b.payment_collect as "paymentCollect", b.currency,
            b.arrival_date::text as arrival, b.departure_date::text as departure,
            (b.created_at at time zone p.timezone)::date::text as "bookedOn",
            b.total_amount_minor::float8 as "totalMinor", ${unusedSql()}::float8 as "unusedMinor",
            ${roomChargesSql()}::float8 as "roomChargesMinor",
            ${otherChargesSql()}::float8 as "otherChargesMinor", ${paidSql()}::float8 as "paidMinor",
            ${nobodyCameSql()} as "nobodyCame", b.guest_id as "guestId",
            exists (select 1 from guest g where g.id = b.guest_id and g.erased_at is not null) as forgotten
          from booking b join property p on p.id = b.property_id where ${where}`,
    );
    if (rows.length === 0) return [];
    const plans = await this.tx
      .select()
      .from(s.paymentSchedule)
      .where(
        inArray(
          s.paymentSchedule.bookingId,
          rows.map((r) => r.bookingId),
        ),
      )
      .orderBy(asc(s.paymentSchedule.dueOn));
    const agreed = new Map<string, AgreedInstalment[]>();
    for (const i of plans)
      agreed.set(i.bookingId, [
        ...(agreed.get(i.bookingId) ?? []),
        {
          id: i.id,
          name: i.name,
          terms: i.terms,
          position: i.position,
          dueOn: i.dueOn,
          amountMinor: i.amountMinor,
          state: i.state as AgreedInstalment["state"],
        },
      ]);
    return rows.map((r) => ({ ...r, agreed: agreed.get(r.bookingId) ?? [] }));
  }

  /** One stay's money. `lock` holds the booking, so that two payments of it wait for each other. */
  async facts(bookingId: string, nowIso: string, lock = false): Promise<StayFacts | null> {
    if (lock) await this.tx.execute(sql`select 1 from booking where id = ${bookingId} for update`);
    return (await this.read(sql`b.id = ${bookingId}`, nowIso))[0] ?? null;
  }

  /**
   * Stays that owe something now: an instalment whose day has come, a guest who is in the house or
   * has left, a cancellation fee. The exact amount is `stayMoney`'s answer for each. With
   * `onlyInstalments`, what may be collected by itself: never from a guest who left long ago.
   */
  async owing(nowIso: string, opts: { onlyInstalments?: boolean } = {}): Promise<StayFacts[]> {
    const today = sql`(${nowIso}::timestamptz at time zone p.timezone)::date`;
    const due = sql`exists (select 1 from payment_schedule ps where ps.booking_id = b.id and ps.state <> 'cancelled' and ps.due_on <= ${today})`;
    const rows = await this.read(
      opts.onlyInstalments
        ? sql`b.status <> 'cancelled' and b.payment_collect is distinct from 'ota' and ${due}
              and b.departure_date >= ${today} - 14 and ${balanceSql()} > 0`
        : sql`(b.status = 'cancelled' or b.arrival_date <= ${today} or ${due}) and ${balanceSql()} > 0`,
      nowIso,
    );
    return rows.filter((r) => stayMoney(r, r.today).owed.nowMinor > 0);
  }

  /**
   * Guests who have paid more than their stay costs now, with how much is still to be given back:
   * a refund on its way to the card is not. What a channel collected is the channel's to refund.
   */
  async owedBack(nowIso: string): Promise<Array<StayFacts & { backMinor: number }>> {
    const refunding = sql`coalesce((select sum(pm.amount_minor) from payment pm join folio f on f.id = pm.folio_id where f.booking_id = b.id and pm.state = 'refunding'), 0)`;
    const rows = await this.read(
      sql`b.payment_collect is distinct from 'ota' and ${balanceSql()} - ${refunding} < 0`,
      nowIso,
    );
    const under = await rawRows<{ id: string; minor: number }>(
      this.tx,
      sql`select b.id, (-${refunding})::float8 as minor from booking b where b.id = any(${uuids(rows.map((r) => r.bookingId))})`,
    );
    const onItsWay = new Map(under.map((u) => [u.id, u.minor]));
    return rows.flatMap((r) => {
      const { balance } = stayMoney(r, r.today);
      const backMinor =
        balance.kind === "back" ? balance.backMinor - (onItsWay.get(r.bookingId) ?? 0) : 0;
      return backMinor > 0 ? [{ ...r, backMinor }] : [];
    });
  }

  /** Deposits somebody here has to give back (`depositWaitsSql`), the longest waiting first. */
  async depositsToHandBack(nowIso: string): Promise<Array<StayFacts & { deposit: DepositRow }>> {
    const stays = await this.read(
      depositWaitsSql(sql`(${nowIso}::timestamptz at time zone p.timezone)`),
      nowIso,
    );
    if (stays.length === 0) return [];
    const rows = await this.tx
      .select()
      .from(s.deposit)
      .where(
        and(
          eq(s.deposit.state, "held"),
          inArray(
            s.deposit.bookingId,
            stays.map((r) => r.bookingId),
          ),
        ),
      )
      .orderBy(asc(s.deposit.returnOn));
    const byStay = new Map(stays.map((r) => [r.bookingId, r]));
    return rows.map((r) => ({ ...byStay.get(r.bookingId)!, deposit: toDeposit(r) }));
  }

  /** Stays with a kept card and an instalment that falls due in the next days: the guest is told first. */
  async dueSoon(nowIso: string, days: number): Promise<StayFacts[]> {
    const today = sql`(${nowIso}::timestamptz at time zone p.timezone)::date`;
    return this.read(
      sql`b.status <> 'cancelled' and b.payment_collect is distinct from 'ota'
          and exists (select 1 from payment_schedule ps where ps.booking_id = b.id and ps.state = 'scheduled'
                and ps.due_on > ${today} and ps.due_on <= ${today} + ${days}::int)
          and exists (select 1 from payment_instrument pi where pi.booking_id = b.id and pi.customer_ref is not null)
          and ${balanceSql()} > 0`,
      nowIso,
    );
  }

  /** The channel gave the host a card of its own for this stay: the guest has paid already. */
  async paidByVirtualCard(bookingId: string): Promise<boolean> {
    const rows = await rawRows<{ one: number }>(
      this.tx,
      sql`select 1 as one from payment_instrument where booking_id = ${bookingId} and type = 'virtual_card' limit 1`,
    );
    return rows.length > 0;
  }

  /**
   * One of the stays a channel hands over when it is connected: nothing had come from this channel
   * for this listing before that day, and the connection is young. Its guest booked long ago.
   */
  async cameWithConnection(bookingId: string): Promise<boolean> {
    const young = await rawRows<{ channel: string | null; code: string }>(
      this.tx,
      sql`select b.ota_name as channel, c.adapter_code as code
          from booking b join channel_connection c on c.property_id = b.property_id
          where b.id = ${bookingId} and c.adapter_code <> 'direct'
            and c.created_at > b.created_at - interval '14 days'
            and not exists (select 1 from booking x where x.property_id = b.property_id
                  and x.ota_name is not distinct from b.ota_name and x.created_at < b.created_at - interval '1 day')`,
    );
    return young.some((c) => sameChannel(c.channel, c.code));
  }

  /** The agreement of a booking, written once when it is made. */
  async saveAgreement(
    bookingId: string,
    currency: string,
    instalments: readonly Instalment[],
  ): Promise<void> {
    for (const i of instalments) {
      await this.tx
        .insert(s.paymentSchedule)
        .values({
          id: Id.next(),
          orgId: this.orgId,
          bookingId,
          ruleId: i.planId,
          name: i.name,
          terms: i.terms,
          position: i.position,
          dueOn: i.dueOn,
          amountMinor: i.amountMinor,
          currency,
        })
        .onConflictDoNothing();
    }
  }

  /**
   * Bring the stored instalments up to date with the stay as it is now: other dates, another price,
   * a payment that came in, money given back. Called after each of those, so that a list which only
   * reads the table is right too.
   */
  async refreshAgreement(bookingId: string, nowIso: string): Promise<void> {
    const f = await this.facts(bookingId, nowIso);
    if (!f || f.agreed.length === 0) return;
    if (f.status === "cancelled") {
      await this.tx
        .update(s.paymentSchedule)
        .set({ state: "cancelled", settledAt: sql`now()` })
        .where(
          and(
            eq(s.paymentSchedule.bookingId, bookingId),
            inArray(s.paymentSchedule.state, ["scheduled", "failed"]),
          ),
        );
      return;
    }
    // what was agreed waits as it stands: the guest can still turn up (spec 08 §8.10)
    if (f.nobodyCame) return;
    const m = stayMoney(f, f.today);
    const before = new Map(f.agreed.map((i) => [i.id, i]));
    const lines = new Map(m.owed.lines.map((l) => [l.id, l]));
    for (const i of m.plan) {
      const was = before.get(i.id)!;
      const paid = i.amountMinor > 0 && lines.get(i.id)?.state === "paid";
      const state = paid ? "paid" : was.state === "paid" ? "scheduled" : was.state;
      if (state === was.state && i.amountMinor === was.amountMinor && i.dueOn === was.dueOn)
        continue;
      await this.tx
        .update(s.paymentSchedule)
        .set({
          state,
          amountMinor: i.amountMinor,
          dueOn: i.dueOn,
          settledAt: paid ? sql`coalesce(settled_at, now())` : null,
          ...(paid ? { lastError: null } : {}),
        })
        .where(eq(s.paymentSchedule.id, i.id));
    }
  }

  // ---- payments and refunds -------------------------------------------------------------------

  /** Every payment and refund of a booking, on whichever folio, oldest first. */
  async payments(bookingId: string): Promise<PaymentRow[]> {
    const rows = await this.tx
      .select({ p: s.payment })
      .from(s.payment)
      .innerJoin(s.folio, eq(s.folio.id, s.payment.folioId))
      .where(eq(s.folio.bookingId, bookingId))
      .orderBy(asc(s.payment.receivedAt), asc(s.payment.id));
    return rows.map(({ p }) => ({
      id: p.id as Id,
      folioId: p.folioId,
      method: p.method as PaymentMethod,
      amountMinor: p.amountMinor,
      receivedAt: p.receivedAt,
      state: p.state as Payment["state"],
      createdBy: p.createdBy,
      ...(p.reason ? { reason: p.reason } : {}),
      ...(p.refundOf ? { refundOf: p.refundOf as Id } : {}),
      ...(p.providerRef ? { providerRef: p.providerRef } : {}),
    }));
  }

  /** The end of a refund that was on its way; false when somebody else ended it first. */
  async settleRefund(
    id: string,
    r: { ok: true; providerRef: string } | { ok: false; reason: string },
  ): Promise<boolean> {
    const rows = await this.tx
      .update(s.payment)
      .set(
        r.ok
          ? { state: "refunded", providerRef: r.providerRef }
          : { state: "failed", reason: sql`concat_ws(' · ', reason, ${r.reason}::text)` },
      )
      .where(and(eq(s.payment.id, id), eq(s.payment.state, "refunding")))
      .returning({ id: s.payment.id });
    return rows.length > 0;
  }

  /** Refunds that were asked for and never heard of again: the processor is asked once more. */
  async refundsUnderWay(beforeIso: string): Promise<
    Array<{
      id: string;
      bookingId: string;
      amountMinor: number;
      intentRef: string;
      askedAt: string;
    }>
  > {
    return rawRows(
      this.tx,
      sql`select r.id, f.booking_id as "bookingId", (-r.amount_minor)::float8 as "amountMinor", p.provider_ref as "intentRef",
            to_char(r.received_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "askedAt"
          from payment r join payment p on p.id = r.refund_of join folio f on f.id = r.folio_id
          where r.state = 'refunding' and r.received_at < ${beforeIso}::timestamptz and p.provider_ref is not null
          order by r.received_at limit 50`,
    );
  }

  // ---- tries at taking money ------------------------------------------------------------------

  async addAttempt(
    a: Omit<AttemptRow, "id" | "intentRef" | "nextAction" | "state" | "failure" | "createdAt"> & {
      createdAt: string;
    },
  ): Promise<string> {
    const id = Id.next();
    await this.tx.insert(s.paymentAttempt).values({ id, orgId: this.orgId, ...a });
    return id;
  }

  async attempt(id: string, lock = false): Promise<AttemptRow | null> {
    if (lock) await this.tx.execute(sql`select 1 from payment_attempt where id = ${id} for update`);
    const [r] = await this.tx
      .select()
      .from(s.paymentAttempt)
      .where(eq(s.paymentAttempt.id, id))
      .limit(1);
    return r ? toAttempt(r) : null;
  }

  async updateAttempt(
    id: string,
    patch: Partial<{
      intentRef: string;
      nextAction: string | null;
      state: AttemptRow["state"];
      failure: string | null;
      paymentId: string;
      settledAt: string;
    }>,
  ): Promise<void> {
    await this.tx.update(s.paymentAttempt).set(patch).where(eq(s.paymentAttempt.id, id));
  }

  /** Tries still open, oldest first: all of a booking's, or everybody's made before a moment. */
  async openAttempts(by: { bookingId: string } | { beforeIso: string }): Promise<AttemptRow[]> {
    const rows = await this.tx
      .select()
      .from(s.paymentAttempt)
      .where(
        and(
          eq(s.paymentAttempt.state, "open"),
          "bookingId" in by
            ? eq(s.paymentAttempt.bookingId, by.bookingId)
            : sql`${s.paymentAttempt.createdAt} < ${by.beforeIso}::timestamptz`,
        ),
      )
      .orderBy(asc(s.paymentAttempt.createdAt))
      .limit(100);
    return rows.map(toAttempt);
  }

  async addRequest(r: {
    bookingId: string;
    kind: "ask" | "notice" | "deposit";
    amountMinor: number;
    currency: string;
    messageId: string | null;
    createdBy: string | null;
    createdAt: string;
  }): Promise<void> {
    await this.tx.insert(s.paymentRequest).values({ id: Id.next(), orgId: this.orgId, ...r });
  }

  /** Asks and refused charges since money last came in, per booking, in property-local days. */
  async history(
    bookings: ReadonlyArray<{ bookingId: string; timezone: string }>,
  ): Promise<Map<string, CollectionHistory>> {
    const out = new Map<string, CollectionHistory>();
    if (bookings.length === 0) return out;
    const rows = await rawRows<CollectionHistory & { bookingId: string }>(
      this.tx,
      sql`with b as (
            select b.id, p.timezone as tz,
              (select max(pm.received_at) from payment pm join folio f on f.id = pm.folio_id
                where f.booking_id = b.id and pm.state = 'captured' and pm.amount_minor > 0) as paid_at
            from booking b join property p on p.id = b.property_id
            where b.id = any(${uuids(bookings.map((x) => x.bookingId))}))
          select b.id as "bookingId",
            coalesce(a.n, 0)::int as asks, a.last_on as "lastAskOn", a.notice_on as "lastNoticeOn",
            coalesce(t.n, 0)::int as refusals, t.last_on as "lastTryOn", t.failure as "lastFailure"
          from b
          left join lateral (
            select count(*) filter (where r.kind = 'ask') as n,
              ((max(r.created_at) filter (where r.kind = 'ask')) at time zone b.tz)::date::text as last_on,
              ((max(r.created_at) filter (where r.kind = 'notice')) at time zone b.tz)::date::text as notice_on
            from payment_request r where r.booking_id = b.id and (b.paid_at is null or r.created_at > b.paid_at)
          ) a on true
          left join lateral (
            select count(*) as n, (max(x.created_at) at time zone b.tz)::date::text as last_on,
              (array_agg(x.failure order by x.created_at desc))[1] as failure
            from payment_attempt x where x.booking_id = b.id and x.purpose = 'stay' and x.source <> 'guest'
              and x.state = 'failed' and (b.paid_at is null or x.created_at > b.paid_at)
          ) t on true`,
    );
    for (const { bookingId, ...h } of rows) out.set(bookingId, h);
    return out;
  }

  // ---- the card the guest let us keep ---------------------------------------------------------

  async keptCard(bookingId: string): Promise<KeptCardRow | null> {
    return (await this.keptCards([bookingId])).get(bookingId) ?? null;
  }

  async keptCards(bookingIds: readonly string[]): Promise<Map<string, KeptCardRow>> {
    const out = new Map<string, KeptCardRow>();
    if (bookingIds.length === 0) return out;
    const rows = await this.tx
      .select()
      .from(s.paymentInstrument)
      .where(
        and(
          inArray(s.paymentInstrument.bookingId, [...bookingIds]),
          sql`${s.paymentInstrument.customerRef} is not null and ${s.paymentInstrument.providerTokenRef} is not null`,
        ),
      )
      .orderBy(asc(s.paymentInstrument.createdAt));
    // the last one kept is the one that counts
    for (const r of rows)
      out.set(r.bookingId, {
        id: r.id,
        provider: r.provider ?? "",
        customerRef: r.customerRef!,
        methodRef: r.providerTokenRef!,
        label: cardName(r.cardType, r.maskedNumber),
        expiry: r.expiry,
        consentAt: r.consentAt,
      });
    return out;
  }

  /** The guest's own card, kept with their yes; a newer one takes the place of the one before. */
  async keepCard(
    bookingId: string,
    provider: string,
    card: KeptCard,
    nowIso: string,
  ): Promise<void> {
    await this.forgetCard(bookingId);
    await this.tx.insert(s.paymentInstrument).values({
      id: Id.next(),
      orgId: this.orgId,
      bookingId,
      type: "card",
      provider,
      customerRef: card.customerRef,
      providerTokenRef: card.methodRef,
      cardType: card.brand,
      // stored the way the table insists on (payment_instrument_no_pan): stars, never a whole number
      maskedNumber: card.last4 ? `**** ${card.last4}` : null,
      expiry: card.expiry,
      consentAt: nowIso,
    });
  }

  /** Listings where every automatic message is switched off (AUTO-6). */
  async silentProperties(): Promise<Set<string>> {
    const rows = await rawRows<{ id: string }>(
      this.tx,
      sql`select id from property where (settings->>'automation_kill_switch')::boolean`,
    );
    return new Set(rows.map((r) => r.id));
  }

  async forgetCard(bookingId: string): Promise<void> {
    await this.tx
      .delete(s.paymentInstrument)
      .where(
        and(
          eq(s.paymentInstrument.bookingId, bookingId),
          sql`${s.paymentInstrument.customerRef} is not null`,
        ),
      );
  }

  // ---- damage deposits (spec 08 §8.9b) --------------------------------------------------------

  async addDeposit(d: {
    bookingId: string;
    amountMinor: number;
    currency: string;
    opensDaysBefore: number;
    returnDaysAfter: number;
    createdBy: string | null;
    createdAt: string;
  }): Promise<string> {
    const id = Id.next();
    await this.tx.insert(s.deposit).values({ id, orgId: this.orgId, ...d });
    return id;
  }

  /** The deposit of a booking: the one that is alive, otherwise the last one that was settled. */
  async deposit(bookingId: string, lock = false): Promise<DepositRow | null> {
    const [r] = await this.tx
      .select()
      .from(s.deposit)
      .where(eq(s.deposit.bookingId, bookingId))
      .orderBy(
        sql`(${s.deposit.state} in ('asked', 'held', 'settling')) desc`,
        desc(s.deposit.createdAt),
        desc(s.deposit.id),
      )
      .limit(1);
    if (!r) return null;
    return lock ? this.depositById(r.id, true) : toDeposit(r);
  }

  async depositById(id: string, lock = false): Promise<DepositRow | null> {
    if (lock) await this.tx.execute(sql`select 1 from deposit where id = ${id} for update`);
    const [r] = await this.tx.select().from(s.deposit).where(eq(s.deposit.id, id)).limit(1);
    return r ? toDeposit(r) : null;
  }

  async updateDeposit(
    id: string,
    patch: Partial<{
      amountMinor: number;
      opensDaysBefore: number;
      returnDaysAfter: number;
      state: DepositState;
      how: DepositHow;
      providerRef: string | null;
      heldAt: string;
      returnOn: string;
      keptMinor: number;
      damageMinor: number;
      reason: string | null;
      lastError: string | null;
      settledBy: string | null;
      settledAt: string;
    }>,
  ): Promise<void> {
    await this.tx.update(s.deposit).set(patch).where(eq(s.deposit.id, id));
  }

  /**
   * Deposits the guest can leave today, with how often they were asked for this one. The stay is
   * not over and not cancelled.
   */
  async depositsToAsk(
    nowIso: string,
  ): Promise<Array<{ bookingId: string; asks: number; lastAskOn: string | null }>> {
    return rawRows(
      this.tx,
      sql`select d.booking_id as "bookingId", r.n::int as asks, r.last_on as "lastAskOn"
          from deposit d join booking b on b.id = d.booking_id join property p on p.id = b.property_id
          cross join lateral (select (${nowIso}::timestamptz at time zone p.timezone)::date as today) t
          cross join lateral (
            select count(*) as n, (max(x.created_at) at time zone p.timezone)::date::text as last_on
            from payment_request x where x.booking_id = b.id and x.kind = 'deposit' and x.created_at >= d.created_at
          ) r
          where d.state = 'asked' and b.status <> 'cancelled' and b.departure_date >= t.today
            and b.arrival_date - d.opens_days_before <= t.today
          order by b.arrival_date limit 200`,
    );
  }

  /** Decided, and the card processor has yet to answer. */
  async depositsSettling(): Promise<DepositRow[]> {
    const rows = await this.tx
      .select()
      .from(s.deposit)
      .where(eq(s.deposit.state, "settling"))
      .orderBy(asc(s.deposit.settledAt))
      .limit(100);
    return rows.map(toDeposit);
  }

  /** Deposits whose day to go back has come. */
  async depositsToReturn(nowIso: string): Promise<DepositRow[]> {
    const rows = await this.tx
      .select({ d: s.deposit })
      .from(s.deposit)
      .innerJoin(s.booking, eq(s.booking.id, s.deposit.bookingId))
      .innerJoin(s.property, eq(s.property.id, s.booking.propertyId))
      .where(
        and(
          eq(s.deposit.state, "held"),
          sql`${s.deposit.how} <> 'cash'`,
          sql`(${s.deposit.returnOn} <= (${nowIso}::timestamptz at time zone ${s.property.timezone})::date or ${s.booking.status} = 'cancelled')`,
        ),
      )
      .orderBy(asc(s.deposit.returnOn))
      .limit(100);
    return rows.map((r) => toDeposit(r.d));
  }
}

/** Organizations whose guests have something to pay or to leave soon: the ones the collection visits. */
export async function orgsWithGuestMoney(tx: Tx, nowIso: string): Promise<string[]> {
  const rows = await rawRows<{ org_id: string }>(
    tx,
    sql`select org_id from payment_schedule where state in ('scheduled', 'failed') and due_on <= (${nowIso}::timestamptz + interval '5 days')::date
        union select org_id from deposit where state = 'asked'`,
  );
  return rows.map((r) => r.org_id);
}
