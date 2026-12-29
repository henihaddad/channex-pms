import { and, eq, sql } from "drizzle-orm";
import { Id, type Announced, type CardFace, type Instalment } from "@pms/core";
import { dayThere, todayThere } from "../moments.js";
import * as s from "../schema/index.js";
import { ACTING_USER, isoAt, rawRows, uuids, type Tx } from "../tenant.js";
import { whomToAskSql, type WhomToAsk } from "./asking.js";
import { BOOKED_AT } from "./booked-at.js";
import { askNews } from "./outbox.js";

export type ScheduleKind = "rule" | "request";
export type ScheduleState = "scheduled" | "paid" | "cancelled";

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
  /** How often the card they left was refused, why, and when it was tried last. */
  attempts: number;
  lastError: string | null;
  triedAt: string | null;
  paymentId: string | null;
  /** When the guest was last asked for it, and how often. */
  askedAt: string | null;
  asks: number;
  /** The charge they were told about before it is made. */
  told: Announced | null;
  settledAt: string | null;
}

/** A card the guest let us keep: the processor's reference, sealed, and what the guest knows it by. */
export interface KeptCard {
  sealed: string;
  brand: string | null;
  masked: string | null;
  expiry: string | null;
}

const COLUMNS = sql`ps.id, ps.booking_id as "bookingId", ps.kind, ps.rule_id as "ruleId", ps.name, ps.note, ps.due_on::text as "dueOn",
  ps.amount_minor as "amountMinor", ps.currency, ps.state, ps.attempts, ps.last_error as "lastError", ps.payment_id as "paymentId",
  ps.tried_at::text as "triedAt", ps.asked_at::text as "askedAt", ps.asks, ps.settled_at::text as "settledAt",
  case when ps.told_for is not null then json_build_object('dueOn', ps.told_for::text, 'amountMinor', ps.told_minor) end as told`;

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
   * kept as cancelled when the guest already heard about it, or tried to pay it.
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
      } else if (p.asks > 0 || p.attempts > 0 || (await this.tried(p.id))) await this.cancel(p.id);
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
    /** How often its guest was asked already, for one that takes the place of others. */
    asks?: number;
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
        settledAt: sql`now()`,
      })
      .where(eq(s.paymentSchedule.id, id));
  }

  /** A part of it came another way: this is what is still asked for. */
  async lower(id: string, amountMinor: number): Promise<void> {
    await this.tx
      .update(s.paymentSchedule)
      .set({ amountMinor })
      .where(eq(s.paymentSchedule.id, id));
  }

  /** The card they left was refused, or could not be charged. */
  async refused(id: string, reason: string, at: string): Promise<void> {
    await this.tx
      .update(s.paymentSchedule)
      .set({
        attempts: sql`${s.paymentSchedule.attempts} + 1`,
        lastError: reason,
        triedBy: ACTING_USER,
        triedAt: at,
      })
      .where(eq(s.paymentSchedule.id, id));
    await askNews(this.tx, this.orgId);
  }

  /** `messageId`: the message that asked, where it went into a conversation and not by mail. */
  async asked(id: string, at: string, messageId: string | null = null): Promise<void> {
    await this.tx
      .update(s.paymentSchedule)
      .set({ asks: sql`${s.paymentSchedule.asks} + 1`, askedAt: at, askedIn: messageId })
      .where(eq(s.paymentSchedule.id, id));
  }

  /** The guest knows of this charge, and when it is made. */
  async told(id: string, charge: Announced): Promise<void> {
    await this.tx
      .update(s.paymentSchedule)
      .set({ toldFor: charge.dueOn, toldMinor: charge.amountMinor })
      .where(eq(s.paymentSchedule.id, id));
  }

  private async tried(id: string): Promise<boolean> {
    const rows = await rawRows(
      this.tx,
      sql`select 1 from payment_attempt where schedule_id = ${id} limit 1`,
    );
    return rows.length > 0;
  }

  /**
   * The card the guest agreed to have charged later; null when there is none. It goes thirty days
   * after the stay with the rest of the card data (PCI-4).
   */
  async savedCard(bookingId: string): Promise<KeptCard | null> {
    const [r] = await rawRows<KeptCard>(
      this.tx,
      sql`select provider_token_ref as sealed, card_type as brand, masked_number as masked, expiry from payment_instrument
        where booking_id = ${bookingId} and type = 'saved_card' and provider_token_ref is not null order by created_at desc limit 1`,
    );
    return r ?? null;
  }

  /** `card`: which one it is, where the processor says. */
  async keepCard(bookingId: string, sealed: string, card?: CardFace): Promise<void> {
    await this.tx.insert(s.paymentInstrument).values({
      id: Id.next(),
      orgId: this.orgId,
      bookingId,
      type: "saved_card",
      providerTokenRef: sealed,
      // written the way a channel writes its cards: never a whole number (BK-7)
      ...(card
        ? { cardType: card.brand, maskedNumber: `**** ${card.last4}`, expiry: card.expiry }
        : {}),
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

/** What a guest's payment page is for: an amount of the stay, or the damage deposit. */
export interface PaymentLink {
  kind: "amount" | "deposit";
  id: string;
  orgId: string;
  bookingId: string;
}

/** Whose payment page a link opens: read across tenants, by the hash of the token only. */
export async function paymentByLink(tx: Tx, tokenHash: string): Promise<PaymentLink | null> {
  const [r] = await rawRows<PaymentLink>(
    tx,
    sql`select 'amount' as kind, id, org_id as "orgId", booking_id as "bookingId" from payment_schedule where link_token_hash = ${tokenHash}
      union all select 'deposit', id, org_id, booking_id from deposit where link_token_hash = ${tokenHash}`,
  );
  return r ?? null;
}

/** An open amount with everything that decides what happens to it next (`nextSteps`). */
export interface OpenAmount extends ScheduledPayment, WhomToAsk {
  propertyId: string;
  /** The day, and the hour of it, where the place is. */
  today: string;
  hour: number;
  bookedOn: string;
  /** Nobody comes any more, so nobody is asked. */
  cancelled: boolean;
  triedOn: string | null;
  askedOn: string | null;
  /** They left a card with us. */
  cardThere: boolean;
  /** Since when somebody has been paying it, while nobody has heard the end of that. */
  begunAt: string | null;
}

/** Those of some bookings, one of them, or all whose day is between so many days ago and ahead. */
export type WhichAmounts =
  { bookingIds: readonly string[] } | { id: string } | { ago: number; ahead: number };

/** Amounts nobody has paid yet, the earliest first. */
export function openAmounts(tx: Tx, nowIso: string, which: WhichAmounts): Promise<OpenAmount[]> {
  const today = todayThere(nowIso);
  const where =
    "bookingIds" in which
      ? sql`ps.booking_id = any(${uuids(which.bookingIds)})`
      : "id" in which
        ? sql`ps.id = ${which.id}`
        : sql`ps.due_on between ${today} - ${which.ago}::int and ${today} + ${which.ahead}::int`;
  return rawRows<OpenAmount>(
    tx,
    sql`select ${COLUMNS}, b.property_id as "propertyId", ${today}::text as today,
        extract(hour from ${nowIso}::timestamptz at time zone p.timezone)::int as hour, ${dayThere(BOOKED_AT)}::text as "bookedOn",
        b.status = 'cancelled' as cancelled,
        ${dayThere(sql`ps.tried_at`)}::text as "triedOn", ${dayThere(sql`ps.asked_at`)}::text as "askedOn",
        exists (select 1 from payment_instrument pi where pi.booking_id = b.id and pi.type = 'saved_card' and pi.provider_token_ref is not null) as "cardThere",
        ${whomToAskSql({ byHand: sql`ps.kind = 'request'`, price: sql`ps.kind = 'rule'`, askedIn: sql`ps.asked_in` })},
        (select ${isoAt(sql`max(a.created_at)`)} from payment_attempt a where a.schedule_id = ps.id and a.state = 'open') as "begunAt"
      from payment_schedule ps join booking b on b.id = ps.booking_id join property p on p.id = b.property_id
      where ps.state = 'scheduled' and ${where} order by ps.due_on, ps.created_at, ps.id`,
  );
}

/** Organizations with an open amount in those days, across tenants: where the collecting job looks. */
export async function orgsWithOpenAmounts(
  tx: Tx,
  nowIso: string,
  { ago, ahead }: { ago: number; ahead: number },
): Promise<string[]> {
  const today = todayThere(nowIso);
  const rows = await rawRows<{ orgId: string }>(
    tx,
    sql`select distinct ps.org_id as "orgId" from payment_schedule ps join booking b on b.id = ps.booking_id join property p on p.id = b.property_id
      where ps.state = 'scheduled' and ps.due_on between ${today} - ${ago}::int and ${today} + ${ahead}::int order by 1`,
  );
  return rows.map((r) => r.orgId);
}
