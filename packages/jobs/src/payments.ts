import { amountText, type DepositPlan } from "@pms/core";
import {
  asSystem,
  DrizzleBillingRepository,
  DrizzleDepositRepository,
  DrizzlePaymentScheduleRepository,
  duePayments,
  withoutTenant,
  type KeptCard,
  type ScheduledPayment,
  type Tx,
} from "@pms/db";
import { askingAt, mayWrite, takesPayments, type Asking } from "./asking.js";
import { followPayments, stayCost } from "./booking-money.js";
import type { TxRunner } from "./channels.js";
import { daysOfDeposit } from "./deposit-days.js";
import { guestLetterFor } from "./guest-mail.js";
import {
  askGuest,
  payOnPage,
  payPageLink,
  payPlace,
  takeFromCard,
  type AskOutcome,
  type ChargeResult,
  type PayInput,
  type PaymentsDeps,
  type PayPlace,
  type PayResult,
  type ToPay,
} from "./pay.js";

/**
 * Money that is due after the booking was made (spec 10 §10.4b): an instalment the payment
 * rules worked out, or an amount somebody asked for. A card the guest left is charged on the
 * day; without one the guest gets a page of their own to pay on, by mail or by a link the host
 * copies. Whatever is taken lands on the folio, and what is still open follows it.
 */

// ---- the guest's payment page (PAY-7) ---------------------------------------------------------------

/** The address of the page for one amount: the same one each time it is asked for. */
export const paymentLink = (
  deps: Pick<PaymentsDeps, "crypto" | "appUrl">,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<string> => payPageLink(deps, new DrizzlePaymentScheduleRepository(tx, orgId), id);

export interface PaymentPage extends PayPlace {
  id: string;
  /** `closed`: no longer owed, because the stay was cancelled, changed or paid another way. */
  state: "open" | "paid" | "closed";
  note: string | null;
  amountMinor: number;
  currency: string;
  dueOn: string;
  paidAt: string | null;
  /** Everything the stay costs, and what has been paid of it. */
  costMinor: number;
  receivedMinor: number;
  /** What is still to come after this amount. */
  later: Array<{ dueOn: string; amountMinor: number }>;
  /** The damage deposit that is still to come, as it would be taken from a card they leave here. */
  deposit: (Pick<DepositPlan, "how" | "opensOn"> & { amountMinor: number }) | null;
}

export async function paymentPage(
  deps: Pick<PaymentsDeps, "crypto" | "clock" | "payments">,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<PaymentPage | null> {
  const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
  const p = await schedule.get(id);
  const at = p && (await payPlace(deps, tx, orgId, p.bookingId, { scheduleId: id }));
  if (!p || !at) return null;
  const d = await new DrizzleDepositRepository(tx, orgId).live(p.bookingId);
  return {
    ...at.place,
    id: p.id,
    state: p.state === "paid" ? "paid" : p.state === "scheduled" ? "open" : "closed",
    note: p.note,
    amountMinor: p.amountMinor,
    currency: p.currency,
    dueOn: p.dueOn,
    paidAt: p.state === "paid" ? p.settledAt : null,
    costMinor: stayCost(at.stay),
    receivedMinor: at.stay.receivedMinor,
    later: (await schedule.list(p.bookingId))
      .filter((x) => x.id !== p.id && x.state === "scheduled" && x.dueOn >= p.dueOn)
      .map((x) => ({ dueOn: x.dueOn, amountMinor: x.amountMinor })),
    deposit:
      d?.state === "asked" && d.comes && d.createdBy === null
        ? { ...daysOfDeposit(deps, d, true), amountMinor: d.amountMinor }
        : null,
  };
}

/**
 * One amount of a stay: what it is today, and what becomes of the money. It goes on the folio, on
 * the amount itself, and off what is asked next; a card we charged ourselves and that was refused
 * is tried again tomorrow.
 */
export function amountToPay(deps: PaymentsDeps, orgId: string, id: string): ToPay {
  const scheduleIn = (tx: Tx) => new DrizzlePaymentScheduleRepository(tx, orgId);
  return {
    paidFor: { scheduleId: id },
    async read(tx, { lock }) {
      const p = await scheduleIn(tx).get(id, lock);
      return (
        p && {
          state: p.state === "paid" ? "paid" : p.state === "scheduled" ? "open" : "closed",
          bookingId: p.bookingId,
          amountMinor: p.amountMinor,
          currency: p.currency,
          capture: "automatic",
          name: p.name,
        }
      );
    },
    async paid(tx, a, intent) {
      const schedule = scheduleIn(tx);
      const p = (await schedule.get(id))!;
      const billing = new DrizzleBillingRepository(tx, orgId);
      const paymentId = await billing.addPayment(
        await billing.ensureFolio(p.bookingId),
        {
          method: "card",
          amountMinor: a.amountMinor,
          state: "captured",
          providerRef: intent.intentId,
        },
        a.createdBy ?? undefined,
      );
      // paid twice, on a page the guest had left open: the folio shows what is too much
      if (p.state !== "paid") await schedule.paid(p.id, paymentId, a.amountMinor);
      if (intent.savedCard)
        await schedule.keepCard(p.bookingId, await deps.crypto.seal(intent.savedCard), intent.card);
      await followPayments(deps, tx, orgId, p.bookingId);
      const letter = await guestLetterFor(deps, tx, orgId, p.bookingId);
      if (!letter) return { paymentId, letter: null };
      const next = (await schedule.list(p.bookingId)).find((x) => x.state === "scheduled");
      const price = (minor: number): string => amountText(minor, p.currency, letter.who.locale);
      return {
        paymentId,
        letter: letter.mail("payment_received", {
          amount: price(a.amountMinor),
          ...(next ? { nextAmount: price(next.amountMinor), nextDate: next.dueOn } : {}),
        }),
      };
    },
    refused: (tx, why) => scheduleIn(tx).refused(id, why, deps.clock.now().toString()),
  };
}

/** The guest pays one amount on its page (PAY-7). */
export const payScheduled = (
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  input: PayInput,
  run: TxRunner,
): Promise<PayResult> => payOnPage(deps, orgId, amountToPay(deps, orgId, id), input, run);

/** One amount from the card the guest left (PAY-8), by the job or by one of the team (`by`). */
export const chargeKeptCard = (
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  run: TxRunner,
  by: string | null = null,
): Promise<ChargeResult> => takeFromCard(deps, orgId, amountToPay(deps, orgId, id), run, by);

// ---- asking (PAY-7) ----------------------------------------------------------------------------------

export interface PaymentRequest {
  bookingId: string;
  currency: string;
  amountMinor: number;
  dueOn: string;
  note: string | null;
  requestedBy: string | null;
}

/** An amount a person asks a guest for; what the rules still expect is asked for less it. */
export async function requestPayment(
  deps: Pick<PaymentsDeps, "clock">,
  tx: Tx,
  orgId: string,
  r: PaymentRequest,
): Promise<string> {
  const id = await new DrizzlePaymentScheduleRepository(tx, orgId).request({
    ...r,
    name: "Payment request",
  });
  await followPayments(deps, tx, orgId, r.bookingId);
  return id;
}

/** Drop an amount that is still open. The rules may ask for it again, where one expects it. */
export async function cancelPayment(
  deps: Pick<PaymentsDeps, "clock">,
  tx: Tx,
  orgId: string,
  p: Pick<ScheduledPayment, "id" | "bookingId">,
): Promise<void> {
  await new DrizzlePaymentScheduleRepository(tx, orgId).cancel(p.id);
  await followPayments(deps, tx, orgId, p.bookingId);
}

/** Write to the guest about one amount, now. */
export const askForPayment = (
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  run: TxRunner,
  template: "payment_due" | "payment_reminder" | "payment_declined" = "payment_due",
): Promise<AskOutcome> =>
  askGuest(
    deps,
    run,
    async (tx) => {
      const p = await new DrizzlePaymentScheduleRepository(tx, orgId).get(id);
      if (!p || p.state !== "scheduled") return "closed";
      const { by, words } = await askingAt(deps, tx, orgId);
      if (by === null) return "no_way";
      const letter = await guestLetterFor(deps, tx, orgId, p.bookingId, "when needed");
      if (!letter) return "no_email";
      return letter.mail(template, {
        amount: amountText(p.amountMinor, p.currency, letter.who.locale),
        dueOn: p.dueOn,
        ...(p.note ? { note: p.note } : {}),
        ...(by === "link" ? { url: await paymentLink(deps, tx, orgId, id) } : { howToPay: words! }),
      });
    },
    (tx, at) => new DrizzlePaymentScheduleRepository(tx, orgId).asked(id, at),
  );

// ---- payments.collect ----------------------------------------------------------------------------------

export interface CollectRun {
  /** Kept cards charged, and refused. */
  charged: number;
  failed: number;
  /** Guests sent the link to their page. */
  asked: number;
  cancelled: number;
}

/**
 * payments.collect: every quarter of an hour, take or ask for the amounts whose day has come at
 * their property. A refused card is tried again the next day, three times in all, and the guest
 * is told at the first refusal. A guest is asked twice, three days apart and between nine and
 * eight in the evening where the stay is; after that the amount waits for the host as overdue.
 * Where no card can be charged they get the host's own words on how to pay (§10.4c).
 */
export async function collectDuePayments(deps: PaymentsDeps): Promise<CollectRun> {
  const now = deps.clock.now().toString();
  const out: CollectRun = { charged: 0, failed: 0, asked: 0, cancelled: 0 };
  const asking = new Map<string, Asking>();
  const online = takesPayments(deps.payments);
  for (const item of await withoutTenant(deps.db, (tx) => duePayments(tx, now, online))) {
    try {
      const { orgId } = item;
      const here =
        asking.get(orgId) ?? (await asSystem(deps.db, orgId, (tx) => askingAt(deps, tx, orgId)));
      asking.set(orgId, here);
      const r = await collectOne(deps, item, here);
      if (r) out[r]++;
    } catch (e) {
      out.failed++;
      deps.log.error(
        { scheduleId: item.id, err: e instanceof Error ? e.message : String(e) },
        "payments.collect.error",
      );
    }
  }
  if (out.charged + out.failed + out.asked + out.cancelled > 0)
    deps.log.info(out, "payments.collect.done");
  return out;
}

/** The first time a card we charged is refused, its guest hears so and gets the link to pay. */
export async function tellOfRefusal(
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  run: TxRunner,
): Promise<void> {
  const tell = await run(async (tx) => {
    const p = await new DrizzlePaymentScheduleRepository(tx, orgId).get(id);
    return (
      p?.state === "scheduled" &&
      p.attempts === 1 &&
      (await mayWrite(tx, orgId, p.bookingId, await askingAt(deps, tx, orgId)))
    );
  });
  if (tell) await askForPayment(deps, orgId, id, run, "payment_declined");
}

async function collectOne(
  deps: PaymentsDeps,
  item: ScheduledPayment & { orgId: string },
  asking: Asking,
): Promise<keyof CollectRun | null> {
  const { orgId } = item;
  const run: TxRunner = (fn) => asSystem(deps.db, orgId, fn);
  const now = await run(async (tx) => {
    // the stay may have moved since the plan was written: ask for what is owed today
    await followPayments(deps, tx, orgId, item.bookingId);
    const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
    const p = await schedule.get(item.id);
    if (p?.state !== "scheduled") return null;
    const card: KeptCard | null = await schedule.savedCard(item.bookingId);
    return { p, card, write: await mayWrite(tx, orgId, item.bookingId, asking) };
  });
  if (!now) return "cancelled";
  if (now.card && now.p.kind === "rule" && deps.payments.chargeSaved && now.p.attempts < 3) {
    const r = await chargeKeptCard(deps, orgId, item.id, run);
    if (r.state === "paid") return "charged";
    // no answer: the sweep finds out, and until it has nobody is asked for this money
    if (r.state !== "declined") return null;
    await tellOfRefusal(deps, orgId, item.id, run);
    return "failed";
  }
  if (!now.write) return null;
  const outcome = await askForPayment(
    deps,
    orgId,
    item.id,
    run,
    now.p.asks === 0 ? "payment_due" : "payment_reminder",
  );
  return outcome === "asked" ? "asked" : null;
}
