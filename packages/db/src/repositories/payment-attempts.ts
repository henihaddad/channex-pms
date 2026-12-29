import { eq, sql, type SQL } from "drizzle-orm";
import {
  ANSWER_MINUTES,
  ASKED_AGAIN_DAYS,
  Id,
  type AttemptSource,
  type AttemptState,
  type Crypto,
} from "@pms/core";
import * as s from "../schema/index.js";
import { isoAt, rawRows, uuids, type Tx } from "../tenant.js";
import type { HoldRow } from "./booking-engine.js";

/** One try to pay (spec 10 §10.4d); what the states mean stands with `AttemptState`. */
export interface PaymentAttempt {
  id: string;
  orgId: string;
  /** What it pays: a checkout, an amount a booking is asked for, or its deposit. */
  holdId: string | null;
  scheduleId: string | null;
  depositId: string | null;
  bookingId: string | null;
  /** Nought: a card is kept, and nothing is taken. */
  amountMinor: number;
  currency: string;
  provider: string;
  intentRef: string | null;
  state: AttemptState;
  failure: string | null;
  /** What the processor calls the refund, once it was sent back. */
  refundRef: string | null;
  source: AttemptSource;
  keepCard: boolean;
  paymentId: string | null;
  createdBy: string | null;
  createdAt: string;
  /** When it was paid, refused, let go of or sent back; until it is sent back, when that began. */
  settledAt: string | null;
}
export type PaidFor = { holdId: string } | { scheduleId: string } | { depositId: string };
export type NewAttempt = PaidFor &
  Pick<PaymentAttempt, "bookingId" | "amountMinor" | "currency" | "provider" | "source"> &
  Pick<PaymentAttempt, "keepCard" | "createdBy" | "createdAt">;

const COLUMNS = sql`a.id, a.org_id as "orgId", a.hold_id as "holdId", a.schedule_id as "scheduleId",
  a.deposit_id as "depositId", a.booking_id as "bookingId",
  a.amount_minor as "amountMinor", a.currency, a.provider, a.intent_ref as "intentRef", a.state, a.failure, a.refund_ref as "refundRef", a.source,
  a.keep_card as "keepCard", a.payment_id as "paymentId", a.created_by as "createdBy", ${isoAt(sql`a.created_at`)} as "createdAt",
  ${isoAt(sql`a.settled_at`)} as "settledAt"`;

const forThis = (w: PaidFor): SQL =>
  "holdId" in w
    ? sql`a.hold_id = ${w.holdId}`
    : "scheduleId" in w
      ? sql`a.schedule_id = ${w.scheduleId}`
      : sql`a.deposit_id = ${w.depositId}`;

export class DrizzlePaymentAttemptRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  async begin(a: NewAttempt): Promise<PaymentAttempt> {
    const id = Id.next();
    await this.tx.insert(s.paymentAttempt).values({ id, orgId: this.orgId, ...a });
    return (await this.get(id))!;
  }

  /** `lock` holds the row until the transaction ends, so an answer is written down once. */
  async get(id: string, lock = false): Promise<PaymentAttempt | null> {
    const [r] = await rawRows<PaymentAttempt>(
      this.tx,
      sql`select ${COLUMNS} from payment_attempt a where a.id = ${id} ${lock ? sql`for update` : sql``}`,
    );
    return r ?? null;
  }

  /** The last try for something, whatever became of it. */
  async latest(w: PaidFor): Promise<PaymentAttempt | null> {
    const [r] = await rawRows<PaymentAttempt>(
      this.tx,
      sql`select ${COLUMNS} from payment_attempt a where ${forThis(w)} order by a.created_at desc, a.id desc limit 1`,
    );
    return r ?? null;
  }

  /** What of a booking somebody has begun to pay, an amount or the deposit, and nobody has heard the end of. */
  underWay(bookingId: string): Promise<Array<{ id: string; since: string }>> {
    return rawRows(
      this.tx,
      sql`select coalesce(a.schedule_id, a.deposit_id) as id, ${isoAt(sql`a.created_at`)} as since from payment_attempt a
        where a.booking_id = ${bookingId} and a.hold_id is null and a.state = 'open'`,
    );
  }

  async update(
    id: string,
    patch: Partial<
      Pick<
        PaymentAttempt,
        "state" | "intentRef" | "failure" | "refundRef" | "bookingId" | "paymentId"
      >
    > & { settledAt?: string },
  ): Promise<void> {
    await this.tx.update(s.paymentAttempt).set(patch).where(eq(s.paymentAttempt.id, id));
  }
}

/** What they called themselves at the checkout, for payments that never became a booking. */
export async function whoPaid(
  tx: Tx,
  crypto: Pick<Crypto, "open">,
  attemptIds: readonly string[],
): Promise<Map<string, string>> {
  const rows = await rawRows<{ id: string; sealed: string }>(
    tx,
    sql`select a.id, h.guest_enc as sealed from payment_attempt a join booking_hold h on h.id = a.hold_id
        where a.id = any(${uuids(attemptIds)}) and h.guest_enc is not null`,
  );
  const names = new Map<string, string>();
  for (const { id, sealed } of rows) {
    const { name, surname } = JSON.parse(await crypto.open(sealed)) as NonNullable<
      HoldRow["guest"]
    >;
    names.set(id, `${name} ${surname}`.trim());
  }
  return names;
}

/** Money `a` that would not go back is young enough to be sent once more, by itself. */
export const attemptAskedAgain = (nowIso: string): SQL =>
  sql`a.created_at > ${nowIso}::timestamptz - make_interval(days => ${ASKED_AGAIN_DAYS})`;

/**
 * Tries somebody has to look at, across tenants, oldest first: those nobody has heard the end of,
 * money that is to go back while nobody knows whether it did, and once a day for a week what the
 * processor refused to send back.
 */
export async function unsettledAttempts(tx: Tx, nowIso: string): Promise<PaymentAttempt[]> {
  const now = sql`${nowIso}::timestamptz`;
  return rawRows<PaymentAttempt>(
    tx,
    sql`select ${COLUMNS} from payment_attempt a
      where ((a.state in ('open', 'left') or (a.state = 'returning' and a.failure is null))
          and a.created_at <= ${now} - make_interval(mins => ${ANSWER_MINUTES}))
        or (a.state = 'returning' and a.failure is not null and a.settled_at < ${now} - interval '20 hours' and ${attemptAskedAgain(nowIso)})
      order by a.created_at`,
  );
}
