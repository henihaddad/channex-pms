import {
  amountText,
  soldHere,
  type Clock,
  type Crypto,
  type Mailer,
  type PaymentIntent,
  type PaymentProvider,
  withoutEnding,
} from "@pms/core";
import {
  asSystem,
  DrizzleBillingRepository,
  DrizzlePaymentPlanRepository,
  DrizzlePaymentScheduleRepository,
  DrizzleTermsRepository,
  duePayments,
  withoutTenant,
  type Db,
  type KeptCard,
  type PaymentAttempt,
  type ScheduledPayment,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { askingAt, takesPayments, type Asking } from "./asking.js";
import {
  askFor,
  attemptsOf,
  cameIn,
  goOn,
  minutesSince,
  notPaid,
  type NotPaid,
} from "./attempts.js";
import { followPayments, stayCost } from "./booking-money.js";
import type { TxRunner } from "./channels.js";
import { guestContact } from "./guest-contact.js";
import { guestLetterFor, sendQuietly, type GuestMail } from "./guest-mail.js";

/**
 * Money that is due after the booking was made (spec 10 §10.4b): an instalment the payment
 * rules worked out, or an amount somebody asked for. A card the guest left is charged on the
 * day; without one the guest gets a page of their own to pay on, by mail or by a link the host
 * copies. Whatever is taken lands on the folio, and what is still open follows it.
 */
export interface PaymentsDeps {
  db: Db;
  payments: PaymentProvider;
  clock: Clock;
  crypto: Crypto;
  mailer: Mailer;
  log: Logger;
  /** Public base URL, for the address of the payment page. */
  appUrl?: string;
}

// ---- the guest's payment page (PAY-7) ---------------------------------------------------------------

/** The address of the page for one amount: the same one each time it is asked for. */
export async function paymentLink(
  deps: Pick<PaymentsDeps, "crypto" | "appUrl">,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<string> {
  const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
  const sealed = await schedule.linkToken(id);
  const token = sealed ? await deps.crypto.open(sealed) : deps.crypto.randomToken(24);
  if (!sealed)
    await schedule.setLink(id, {
      hash: deps.crypto.sha256Hex(token),
      sealed: await deps.crypto.seal(token),
    });
  return `${withoutEnding(deps.appUrl ?? "", "/")}/pay/${token}`;
}

export interface PaymentPage {
  id: string;
  bookingId: string;
  /** `closed`: no longer owed, because the stay was cancelled, changed or paid another way. */
  state: "open" | "paid" | "closed";
  note: string | null;
  amountMinor: number;
  currency: string;
  dueOn: string;
  paidAt: string | null;
  reference: string;
  property: { id: string; title: string; photoUrl: string | null; timezone: string };
  arrivalDate: string;
  departureDate: string;
  guestName: string | null;
  /** Everything the stay costs, and what has been paid of it. */
  costMinor: number;
  receivedMinor: number;
  /** What is still to come after this amount. */
  later: Array<{ dueOn: string; amountMinor: number }>;
  /** Other ways to pay, in the host's own words. */
  howToPay: string | null;
  /** They began to pay it, and nobody has heard the end of it. */
  underWay: boolean;
}

export async function paymentPage(
  deps: Pick<PaymentsDeps, "crypto">,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<PaymentPage | null> {
  const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
  const p = await schedule.get(id);
  if (!p) return null;
  const stay = await new DrizzleTermsRepository(tx, orgId).stay(p.bookingId);
  const who = await guestContact(deps, tx, orgId, p.bookingId);
  if (!stay || !who) return null;
  return {
    id: p.id,
    bookingId: p.bookingId,
    state: p.state === "paid" ? "paid" : p.state === "scheduled" ? "open" : "closed",
    note: p.note,
    amountMinor: p.amountMinor,
    currency: p.currency,
    dueOn: p.dueOn,
    paidAt: p.state === "paid" ? p.settledAt : null,
    reference: who.reference,
    property: {
      id: stay.propertyId,
      title: who.propertyTitle,
      photoUrl: who.photoUrl,
      timezone: stay.timezone,
    },
    arrivalDate: stay.arrivalDate,
    departureDate: stay.departureDate,
    guestName: who.name || null,
    costMinor: stayCost(stay),
    receivedMinor: stay.receivedMinor,
    later: (await schedule.list(p.bookingId))
      .filter((x) => x.id !== p.id && x.state === "scheduled" && x.dueOn >= p.dueOn)
      .map((x) => ({ dueOn: x.dueOn, amountMinor: x.amountMinor })),
    howToPay: await new DrizzlePaymentPlanRepository(tx, orgId).howToPay(),
    underWay: (await attemptsOf(tx, orgId).latest({ scheduleId: p.id }))?.state === "open",
  };
}

export interface PayInput {
  /** From the processor's card field; none on a page of its own, or when they only come back. */
  paymentMethodToken: string | null;
  /** They come back from the processor's page: what became of it, before anything new. */
  back?: boolean;
  /** Keep the card for the amounts still to come; the guest was told so on the page. */
  keepCard: boolean;
  /** Where a hosted checkout sends the guest back to. */
  returnUrl: string;
}

export type PayResult =
  | NotPaid
  | { state: "paid" }
  | { state: "closed" }
  /** Pressed without a card: there is nothing to pay with. */
  | { state: "card_needed" };

/**
 * Pay one amount (PAY-7): what the amount is today, never what a browser says. A try that is still
 * open comes first, so whoever presses twice, in two tabs or after a lost answer, pays once.
 */
export async function payScheduled(
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  input: PayInput,
  run: TxRunner,
): Promise<PayResult> {
  const redirect = deps.payments.checkout === "redirect";
  const token = input.paymentMethodToken ?? "";
  const found = await run(async (tx) => {
    const p = await new DrizzlePaymentScheduleRepository(tx, orgId).get(id);
    return p && { p, last: await attemptsOf(tx, orgId).latest({ scheduleId: id }) };
  });
  if (!found) return { state: "closed" };
  const { p, last } = found;
  if (p.state === "paid") return { state: "paid" };
  /** They only want to know what became of the payment they began. */
  const asks = redirect ? input.back === true : token === "";
  if (last?.state === "open") {
    const wish = { finish: asks && p.state === "scheduled", amountMinor: p.amountMinor };
    const r = await goOn(deps, orgId, last, wish, run);
    if (r !== "gone") return settleScheduled(deps, orgId, last.id, r, run);
  }
  if (p.state !== "scheduled") return { state: "closed" };
  // a page that waited for an answer, and the answer has come in the meantime
  if (asks && last?.state === "failed") return { state: "declined", reason: last.failure ?? "" };
  if (asks && !redirect) return { state: "card_needed" };

  const begun = await beginScheduled(deps, orgId, id, run, {
    source: "guest",
    createdBy: null,
    keepCard: input.keepCard && deps.payments.keepsCards === true,
  });
  if ("state" in begun) return begun;
  const { attempt, who } = begun;
  const intent = await askFor(deps, attempt, (once) =>
    deps.payments.createIntent({
      amountMinor: attempt.amountMinor,
      currency: attempt.currency,
      paymentMethodToken: token,
      capture: "automatic",
      ...(redirect ? { returnUrl: input.returnUrl } : {}),
      description: begun.what,
      ...once,
      ...(attempt.keepCard && who?.email
        ? { keepFor: { name: who.fullName, email: who.email } }
        : {}),
    }),
  );
  return settleScheduled(deps, orgId, attempt.id, intent, run);
}

/**
 * Write down that an amount is about to be paid. The amount is locked and read once more: a second
 * tab that pressed the button in the same moment waits for the first.
 */
async function beginScheduled(
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  run: TxRunner,
  by: Pick<PaymentAttempt, "source" | "createdBy" | "keepCard">,
): Promise<
  | { attempt: PaymentAttempt; who: Awaited<ReturnType<typeof guestContact>>; what: string }
  | { state: "paid" | "closed" | "waiting" }
> {
  return run(async (tx) => {
    const p = await new DrizzlePaymentScheduleRepository(tx, orgId).get(id, true);
    if (p?.state !== "scheduled") return { state: p?.state === "paid" ? "paid" : "closed" };
    const attempts = attemptsOf(tx, orgId);
    if ((await attempts.latest({ scheduleId: id }))?.state === "open") return { state: "waiting" };
    const who = await guestContact(deps, tx, orgId, p.bookingId);
    const attempt = await attempts.begin({
      scheduleId: id,
      bookingId: p.bookingId,
      amountMinor: p.amountMinor,
      currency: p.currency,
      provider: deps.payments.kind,
      createdAt: deps.clock.now().toString(),
      ...by,
      // nobody can be charged later without an address to write to when the bank refuses
      keepCard: by.keepCard && Boolean(who?.email),
    });
    return { attempt, who, what: `${p.name} · ${who?.reference ?? p.bookingId}` };
  });
}

/** Write down what became of a try for an amount, and send the receipt. Null: no answer yet. */
export async function settleScheduled(
  deps: PaymentsDeps,
  orgId: string,
  attemptId: string,
  intent: PaymentIntent | null,
  run: TxRunner,
): Promise<Exclude<PayResult, { state: "card_needed" }>> {
  if (intent === null) return { state: "waiting" };
  const { receipt, ...result } = await run((tx) => settle(deps, tx, orgId, attemptId, intent));
  await sendQuietly(deps, receipt);
  return result;
}

/**
 * The answer to a try for an amount, written down exactly once however many ask for it: the guest
 * who comes back, the sweep, a second tab. Money goes on the folio, on the amount itself, and off
 * what is asked next; a card we charged ourselves and that was refused is tried again tomorrow.
 */
async function settle(
  deps: PaymentsDeps,
  tx: Tx,
  orgId: string,
  attemptId: string,
  intent: PaymentIntent,
): Promise<(NotPaid | { state: "paid" } | { state: "closed" }) & { receipt: GuestMail | null }> {
  const attempts = attemptsOf(tx, orgId);
  const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
  // the amount first, then the try: in this order everywhere
  const scheduleId = (await attempts.get(attemptId))?.scheduleId;
  const p = scheduleId ? await schedule.get(scheduleId, true) : null;
  const a = await attempts.get(attemptId, true);
  if (!p || !a) return { state: "closed", receipt: null };
  if (a.state === "paid") return { state: "paid", receipt: null };
  const nowIso = deps.clock.now().toString();
  if (!cameIn(intent)) {
    if (a.state === "failed") return { state: "declined", reason: a.failure ?? "", receipt: null };
    const r = await notPaid(deps, tx, orgId, a, intent);
    if (r.state === "declined" && a.source !== "guest")
      await schedule.refused(p.id, r.reason, nowIso);
    return { ...r, receipt: null };
  }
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
  await attempts.update(a.id, {
    state: "paid",
    intentRef: intent.intentId,
    paymentId,
    settledAt: nowIso,
  });
  // paid twice, on a page the guest had left open: the folio shows what is too much
  if (p.state !== "paid") await schedule.paid(p.id, paymentId, a.amountMinor);
  if (intent.savedCard)
    await schedule.keepCard(p.bookingId, await deps.crypto.seal(intent.savedCard), intent.card);
  await followPayments(deps, tx, orgId, p.bookingId);
  const letter = await guestLetterFor(deps, tx, orgId, p.bookingId);
  if (!letter) return { state: "paid", receipt: null };
  const next = (await schedule.list(p.bookingId)).find((x) => x.state === "scheduled");
  const price = (minor: number): string => amountText(minor, p.currency, letter.who.locale);
  return {
    state: "paid",
    receipt: letter.mail("payment_received", {
      amount: price(a.amountMinor),
      ...(next ? { nextAmount: price(next.amountMinor), nextDate: next.dueOn } : {}),
    }),
  };
}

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

/** `no_way`: no card can be charged here, and the host has not written how else to pay them. */
export type AskOutcome = "asked" | "no_email" | "closed" | "not_sent" | "no_way";

/**
 * Write to the guest about one amount, now: with the link to a page that takes a card, or in the
 * host's own words where none can be charged.
 */
export async function askForPayment(
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  run: TxRunner,
  template: "payment_due" | "payment_reminder" | "payment_declined" = "payment_due",
): Promise<AskOutcome> {
  const r = await run(async (tx) => {
    const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
    const p = await schedule.get(id);
    if (!p || p.state !== "scheduled") return "closed" as const;
    const { by, words } = await askingAt(deps, tx, orgId);
    if (by === null) return "no_way" as const;
    const letter = await guestLetterFor(deps, tx, orgId, p.bookingId, "when needed");
    if (!letter) return "no_email" as const;
    return letter.mail(template, {
      amount: amountText(p.amountMinor, p.currency, letter.who.locale),
      dueOn: p.dueOn,
      ...(p.note ? { note: p.note } : {}),
      ...(by === "link" ? { url: await paymentLink(deps, tx, orgId, id) } : { howToPay: words! }),
    });
  });
  if (typeof r === "string") return r;
  if (!(await sendQuietly(deps, r))) return "not_sent";
  await run((tx) =>
    new DrizzlePaymentScheduleRepository(tx, orgId).asked(id, deps.clock.now().toString()),
  );
  return "asked";
}

/** A guest who began to pay this recently is still at it: their try is left alone. */
const STILL_AT_IT_MINUTES = 60;

export type ChargeResult =
  | Extract<PayResult, { state: "paid" | "closed" | "declined" | "waiting" }>
  /** The guest left no card, or this processor keeps none. */
  | { state: "no_card" };

/**
 * Charge the card the guest left for one amount (PAY-8), by the job or by one of the team (`by`).
 * Never while another try is open: the guest may be paying it in this very moment, or the answer
 * to an earlier charge got lost, and then the card is not charged a second time.
 */
export async function chargeKeptCard(
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  run: TxRunner,
  by: string | null = null,
): Promise<ChargeResult> {
  const { payments } = deps;
  const found = await run(async (tx) => {
    const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
    const p = await schedule.get(id);
    if (!p) return null;
    return {
      p,
      card: await schedule.savedCard(p.bookingId),
      last: await attemptsOf(tx, orgId).latest({ scheduleId: id }),
    };
  });
  if (!found) return { state: "closed" };
  const { p, card, last } = found;
  if (last?.state === "open") {
    const finish = minutesSince(last.createdAt, deps.clock) < STILL_AT_IT_MINUTES;
    const wish = { finish, amountMinor: p.amountMinor };
    const r = await goOn(deps, orgId, last, wish, run);
    if (r !== "gone") {
      const was = await settleScheduled(deps, orgId, last.id, r, run);
      if (was.state === "requires_action") return { state: "waiting" };
      if (was.state !== "declined") return was;
    }
  }
  if (!card || !payments.chargeSaved) return { state: "no_card" };
  const begun = await beginScheduled(deps, orgId, id, run, {
    source: by ? "staff" : "auto",
    createdBy: by,
    keepCard: false,
  });
  if ("state" in begun) return begun;
  const saved = await deps.crypto.open(card.sealed);
  const intent = await askFor(deps, begun.attempt, (once) =>
    payments.chargeSaved!(saved, {
      amountMinor: begun.attempt.amountMinor,
      currency: begun.attempt.currency,
      capture: "automatic",
      description: begun.what,
      ...once,
    }),
  );
  const r = await settleScheduled(deps, orgId, begun.attempt.id, intent, run);
  // nobody is there to answer a bank: the adapter has made a refusal of that already
  return r.state === "requires_action" ? { state: "waiting" } : r;
}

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

/** Whether the job may write to this guest: never to a channel's, whose rules come first. */
async function mayWrite(tx: Tx, orgId: string, bookingId: string, asking: Asking) {
  const terms = new DrizzleTermsRepository(tx, orgId);
  const stay = asking.byItself ? await terms.stay(bookingId) : null;
  return Boolean(stay && soldHere(stay.otaName) && (await terms.get(bookingId))?.askGuest);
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
