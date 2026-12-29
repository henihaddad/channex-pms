import { and, eq, sql } from "drizzle-orm";
import { Id, type Instalment } from "@pms/core";
import * as s from "../schema/index.js";
import { ACTING_USER, rawRows, type Tx } from "../tenant.js";
import { askNews } from "./outbox.js";

export type ScheduleKind = "rule" | "request";
export type ScheduleState = "scheduled" | "paid" | "failed" | "cancelled";

/** One amount a booking is asked for (spec 10 §10.4b). */
export interface ScheduledPayment {
  id: string;
  bookingId: string;
  kind: ScheduleKind;
  ruleId: string | null;
  name: string;
  note: string | null;
  dueOn: string;
  amountMinor: number;
  currency: string;
  state: ScheduleState;
  attempts: number;
  lastError: string | null;
  paymentId: string | null;
  /** A payment the guest started on the link and has not finished, and what it was for. */
  intentId: string | null;
  intentMinor: number | null;
  /** When the guest was last asked, or their card last tried, and how often they were asked. */
  askedAt: string | null;
  asks: number;
  settledAt: string | null;
}

const COLUMNS = sql`ps.id, ps.booking_id as "bookingId", ps.kind, ps.rule_id as "ruleId", ps.name, ps.note, ps.due_on::text as "dueOn",
  ps.amount_minor as "amountMinor", ps.currency, ps.state, ps.attempts, ps.last_error as "lastError", ps.payment_id as "paymentId",
  ps.intent_id as "intentId", ps.intent_minor as "intentMinor", ps.asked_at::text as "askedAt", ps.asks, ps.settled_at::text as "settledAt"`;

/** The instalments and payment requests of a booking, kept in step with what it costs (spec 10 §10.4b). */
export class DrizzlePaymentScheduleRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  async list(bookingId: string): Promise<ScheduledPayment[]> {
    return rawRows<ScheduledPayment>(
      this.tx,
      sql`select ${COLUMNS} from payment_schedule ps where ps.booking_id = ${bookingId} order by ps.due_on, ps.created_at`,
    );
  }

  /** `lock` holds the row until the transaction ends, so one amount is never paid twice at once. */
  async get(id: string, lock = false): Promise<ScheduledPayment | null> {
    const [r] = await rawRows<ScheduledPayment>(
      this.tx,
      sql`select ${COLUMNS} from payment_schedule ps where ps.id = ${id} ${lock ? sql`for update` : sql``}`,
    );
    return r ?? null;
  }

  /**
   * Make the open instalments say what the rules expect now. An instalment that moved keeps its
   * link and the record of what the guest was sent; one that is no longer owed goes away, or is
   * kept as cancelled when the guest already heard about it.
   */
  async follow(bookingId: string, currency: string, plan: readonly Instalment[]): Promise<void> {
    const open = (await this.list(bookingId)).filter(
      (p) => p.kind === "rule" && p.state === "scheduled",
    );
    for (const p of open) {
      const next = plan.find((i) => i.ruleId === p.ruleId);
      if (next) {
        if (next.dueOn === p.dueOn && next.amountMinor === p.amountMinor && next.name === p.name)
          continue;
        await this.tx
          .update(s.paymentSchedule)
          .set({ dueOn: next.dueOn, amountMinor: next.amountMinor, name: next.name })
          .where(eq(s.paymentSchedule.id, p.id));
      } else if (p.asks > 0 || p.attempts > 0) await this.cancel(p.id);
      else await this.tx.delete(s.paymentSchedule).where(eq(s.paymentSchedule.id, p.id));
    }
    for (const i of plan)
      if (!open.some((p) => p.ruleId === i.ruleId))
        await this.tx
          .insert(s.paymentSchedule)
          .values({
            id: Id.next(),
            orgId: this.orgId,
            bookingId,
            ruleId: i.ruleId,
            name: i.name,
            dueOn: i.dueOn,
            amountMinor: i.amountMinor,
            currency,
          })
          .onConflictDoNothing();
  }

  /** A payment a person asks this guest for (PAY-7). */
  async request(r: {
    bookingId: string;
    currency: string;
    amountMinor: number;
    dueOn: string;
    name: string;
    note: string | null;
    requestedBy: string | null;
  }): Promise<string> {
    const id = Id.next();
    await this.tx
      .insert(s.paymentSchedule)
      .values({ id, orgId: this.orgId, kind: "request", ruleId: null, ...r });
    return id;
  }

  async cancel(id: string): Promise<void> {
    await this.tx
      .update(s.paymentSchedule)
      .set({ state: "cancelled", settledAt: sql`now()` })
      .where(and(eq(s.paymentSchedule.id, id), eq(s.paymentSchedule.state, "scheduled")));
  }

  /** A cancelled booking is asked for nothing more. */
  async cancelOpen(bookingId: string): Promise<void> {
    await this.tx
      .update(s.paymentSchedule)
      .set({ state: "cancelled", settledAt: sql`now()` })
      .where(
        and(eq(s.paymentSchedule.bookingId, bookingId), eq(s.paymentSchedule.state, "scheduled")),
      );
  }

  /** Paid: `amountMinor` is what was really taken, which is what the guest was shown when they paid. */
  async paid(id: string, paymentId: string, amountMinor: number): Promise<void> {
    await this.tx
      .update(s.paymentSchedule)
      .set({
        state: "paid",
        paymentId,
        amountMinor,
        lastError: null,
        intentId: null,
        intentMinor: null,
        intentAt: null,
        settledAt: sql`now()`,
      })
      .where(eq(s.paymentSchedule.id, id));
  }

  /** A card that was refused, or a charge that could not be made: tried again tomorrow until `final`. */
  async refused(id: string, reason: string, at: string, final = false): Promise<void> {
    await this.tx
      .update(s.paymentSchedule)
      .set({
        attempts: sql`${s.paymentSchedule.attempts} + 1`,
        lastError: reason,
        triedBy: ACTING_USER,
        askedAt: at,
        ...(final ? { state: "failed" } : {}),
      })
      .where(eq(s.paymentSchedule.id, id));
    await askNews(this.tx, this.orgId);
  }

  async asked(id: string, at: string): Promise<void> {
    await this.tx
      .update(s.paymentSchedule)
      .set({ asks: sql`${s.paymentSchedule.asks} + 1`, askedAt: at })
      .where(eq(s.paymentSchedule.id, id));
  }

  /** A payment started on the guest's page and not finished, or null when it came to nothing. */
  async started(
    id: string,
    intent: { id: string; amountMinor: number; at: string } | null,
  ): Promise<void> {
    await this.tx
      .update(s.paymentSchedule)
      .set({
        intentId: intent?.id ?? null,
        intentMinor: intent?.amountMinor ?? null,
        intentAt: intent?.at ?? null,
      })
      .where(eq(s.paymentSchedule.id, id));
  }

  /**
   * The card the guest agreed to have charged later, sealed; null when there is none. It goes
   * thirty days after the stay with the rest of the card data (PCI-4).
   */
  async savedCard(bookingId: string): Promise<string | null> {
    const [r] = await rawRows<{ card: string | null }>(
      this.tx,
      sql`select provider_token_ref as card from payment_instrument
        where booking_id = ${bookingId} and type = 'saved_card' and provider_token_ref is not null order by created_at desc limit 1`,
    );
    return r?.card ?? null;
  }

  async keepCard(bookingId: string, sealed: string): Promise<void> {
    await this.tx.insert(s.paymentInstrument).values({
      id: Id.next(),
      orgId: this.orgId,
      bookingId,
      type: "saved_card",
      providerTokenRef: sealed,
    });
  }

  /** The guest asked us to forget it, or the bank says it is gone. */
  async forgetCard(bookingId: string): Promise<void> {
    await this.tx
      .delete(s.paymentInstrument)
      .where(
        and(
          eq(s.paymentInstrument.bookingId, bookingId),
          eq(s.paymentInstrument.type, "saved_card"),
        ),
      );
  }

  /** The sealed token of the guest's payment page, when one was made. */
  async linkToken(id: string): Promise<string | null> {
    const [r] = await this.tx
      .select({ token: s.paymentSchedule.linkTokenEnc })
      .from(s.paymentSchedule)
      .where(eq(s.paymentSchedule.id, id));
    return r?.token ?? null;
  }

  async setLink(id: string, token: { hash: string; sealed: string }): Promise<void> {
    await this.tx
      .update(s.paymentSchedule)
      .set({ linkTokenHash: token.hash, linkTokenEnc: token.sealed })
      .where(eq(s.paymentSchedule.id, id));
  }
}

/** Whose payment page a link opens: read across tenants, by the hash of the token only. */
export async function paymentByLink(
  tx: Tx,
  tokenHash: string,
): Promise<{ id: string; orgId: string; bookingId: string } | null> {
  const [r] = await rawRows<{ id: string; orgId: string; bookingId: string }>(
    tx,
    sql`select id, org_id as "orgId", booking_id as "bookingId" from payment_schedule where link_token_hash = ${tokenHash}`,
  );
  return r ?? null;
}

/**
 * Payments a guest started and did not come back from, across tenants: some of them were paid.
 * Left alone for ten minutes, while the guest may still be at it, and given up after three days.
 */
export async function unfinishedPayments(
  tx: Tx,
  nowIso: string,
  limit = 100,
): Promise<Array<{ id: string; orgId: string; intentId: string }>> {
  return rawRows<{ id: string; orgId: string; intentId: string }>(
    tx,
    sql`select id, org_id as "orgId", intent_id as "intentId" from payment_schedule
      where intent_id is not null and state <> 'paid'
        and intent_at between ${nowIso}::timestamptz - interval '3 days' and ${nowIso}::timestamptz - interval '10 minutes'
      order by intent_at limit ${limit}`,
  );
}

/**
 * Amounts whose day has come at their property and that something can be done about, across
 * tenants: the collection job's queue. There is a card to charge, or a guest who agreed to be
 * written to, has not been asked twice, and can be told how to pay (spec 10 §10.4c). Each is looked
 * at once a day, so a refused card waits a night and nobody is chased. What nothing can be done
 * about stays out: it would stand in the way of everybody behind it.
 */
export async function duePayments(
  tx: Tx,
  nowIso: string,
  /** Whether a card can be charged here at all. */
  online: boolean,
  limit = 200,
): Promise<Array<ScheduledPayment & { orgId: string }>> {
  return rawRows<ScheduledPayment & { orgId: string }>(
    tx,
    sql`select ${COLUMNS}, ps.org_id as "orgId" from payment_schedule ps
      join booking b on b.id = ps.booking_id join property p on p.id = b.property_id
      join organization o on o.id = ps.org_id
      left join booking_terms bt on bt.booking_id = b.id left join guest g on g.id = b.guest_id
      where ps.state = 'scheduled' and ps.intent_id is null
        and ps.due_on <= (${nowIso}::timestamptz at time zone p.timezone)::date
        and ps.due_on > (${nowIso}::timestamptz at time zone p.timezone)::date - 45
        and (ps.asked_at is null or ps.asked_at < ${nowIso}::timestamptz - interval '20 hours')
        and (b.status = 'cancelled'
          or (${online} and ps.attempts < 3 and ps.kind = 'rule' and exists (select 1 from payment_instrument pi
                where pi.booking_id = b.id and pi.type = 'saved_card' and pi.provider_token_ref is not null))
          or (bt.ask_guest and g.email_enc is not null and ps.asks < 2
              and o.settings->>'payment_reminders' is distinct from 'off'
              and (${online} or coalesce(o.settings->>'how_to_pay', '') <> '')
              and (ps.asks = 0 or ps.asked_at < ${nowIso}::timestamptz - interval '3 days')
              and extract(hour from ${nowIso}::timestamptz at time zone p.timezone) between 9 and 19))
      order by ps.due_on limit ${limit}`,
  );
}
