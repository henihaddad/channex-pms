import {
  amountText,
  cardName,
  LONG_AGO_DAYS,
  moneyTalk,
  TOLD_DAYS_BEFORE,
  type Announced,
  type DepositPlan,
} from "@pms/core";
import {
  asSystem,
  DrizzleBillingRepository,
  DrizzleDepositRepository,
  DrizzlePaymentScheduleRepository,
  DrizzleTermsRepository,
  orgsWithOpenAmounts,
  withoutTenant,
  type ScheduledPayment,
  type Tx,
} from "@pms/db";
import { askingAt } from "./asking.js";
import { followPayments, stayCost } from "./booking-money.js";
import type { TxRunner } from "./channels.js";
import { daysOfDeposit } from "./deposit-days.js";
import { eachOrg, oneByOne } from "./each-org.js";
import { moneyLetterFor } from "./guest-mail.js";
import { outlook, stepNow, type Outlook } from "./owing.js";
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
 * day; without one the guest gets a page of their own to pay on, by mail, in their conversation on
 * the channel or by a link the host copies. Whatever is taken lands on the folio, and what is still
 * open follows it.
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
 * the amount itself, and off what is asked next. What the bank said to a card we charged ourselves
 * decides whether and when it is tried again.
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
      const letter = await moneyLetterFor(deps, tx, orgId, p.bookingId, "always");
      if (typeof letter === "string") return { paymentId, letter: null };
      const next = (await schedule.list(p.bookingId)).find((x) => x.state === "scheduled");
      const price = (minor: number): string => amountText(minor, p.currency, letter.who.locale);
      return {
        paymentId,
        letter: await letter.write("payment_received", {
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
  /** How often the guest was asked already, for one that takes the place of others. */
  asks?: number;
}

/**
 * An amount a person asks a guest for; what the rules still expect is asked for less it. A guest of
 * Airbnb can't be asked for money outside Airbnb, whoever wants to ask: it would cost the listing.
 */
export async function requestPayment(
  deps: Pick<PaymentsDeps, "clock">,
  tx: Tx,
  orgId: string,
  r: PaymentRequest,
): Promise<{ id: string } | "airbnb"> {
  const stay = await new DrizzleTermsRepository(tx, orgId).stay(r.bookingId);
  if (stay && moneyTalk(stay.otaName) === null) return "airbnb";
  const id = await new DrizzlePaymentScheduleRepository(tx, orgId).request({
    ...r,
    name: "Payment request",
  });
  await followPayments(deps, tx, orgId, r.bookingId);
  return { id };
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

/** What a guest is written about one amount. */
type AskingLetter = "payment_due" | "payment_reminder" | "payment_declined";

/** The letter that asks for an amount: what its guest does not know yet comes first. */
export const letterFor = (a: Outlook): AskingLetter => {
  if (a.triedOn !== null && (a.askedOn === null || a.triedOn > a.askedOn))
    return "payment_declined";
  return a.asks === 0 ? "payment_due" : "payment_reminder";
};

/** Write to the guest about one amount, now. */
export const askForPayment = (
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  run: TxRunner,
  template: AskingLetter = "payment_due",
): Promise<AskOutcome> =>
  askGuest(
    deps,
    run,
    async (tx) => {
      const p = await new DrizzlePaymentScheduleRepository(tx, orgId).get(id);
      if (!p || p.state !== "scheduled") return "closed";
      const { by, words } = await askingAt(deps, tx, orgId);
      if (by === null) return "no_way";
      const letter = await moneyLetterFor(deps, tx, orgId, p.bookingId);
      if (typeof letter === "string") return letter;
      const today = deps.clock.today(letter.stay.timezone).toString();
      return letter.write(template, {
        amount: amountText(p.amountMinor, p.currency, letter.who.locale),
        // nobody can pay by a day that has gone by
        dueOn: p.dueOn < today ? today : p.dueOn,
        ...(p.note ? { note: p.note } : {}),
        ...(by === "link" ? { url: await paymentLink(deps, tx, orgId, id) } : { howToPay: words! }),
      });
    },
    (tx, at, messageId) => new DrizzlePaymentScheduleRepository(tx, orgId).asked(id, at, messageId),
  );

// ---- payments.collect ----------------------------------------------------------------------------------

export interface CollectRun {
  /** Kept cards charged, and refused. */
  charged: number;
  failed: number;
  /** Guests written to: with a way to pay, or to say that their card will be charged. */
  asked: number;
  told: number;
  /** Amounts that turned out to be owed no longer. */
  cancelled: number;
}

/** The guest hears that the card they left is charged in a few days, and how to pay another way. */
async function tellOfCharge(
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  run: TxRunner,
): Promise<boolean> {
  let charge: Announced | null = null;
  const outcome = await askGuest(
    deps,
    run,
    async (tx) => {
      const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
      const p = await schedule.get(id);
      const card = p && (await schedule.savedCard(p.bookingId));
      if (p?.state !== "scheduled" || !card) return "closed";
      const letter = await moneyLetterFor(deps, tx, orgId, p.bookingId);
      if (typeof letter === "string") return letter;
      charge = { dueOn: p.dueOn, amountMinor: p.amountMinor };
      return letter.write("payment_soon", {
        amount: amountText(p.amountMinor, p.currency, letter.who.locale),
        dueOn: p.dueOn,
        ...(card.masked ? { card: cardName(card.brand, card.masked) } : {}),
        url: await paymentLink(deps, tx, orgId, id),
      });
    },
    (tx) => new DrizzlePaymentScheduleRepository(tx, orgId).told(id, charge!),
  );
  return outcome === "asked";
}

/** The days the job looks at: a charge is announced before its day, and nothing old is dug up. */
const LOOKS_AT = { ago: LONG_AGO_DAYS, ahead: TOLD_DAYS_BEFORE };

/**
 * payments.collect: every quarter of an hour, take or ask for the amounts whose day has come where
 * the stay is, and say which cards will be charged in a few days (spec 10 §10.4d). What is done, and
 * when, is `nextSteps`: the pages of the host read the same.
 */
export async function collectDuePayments(deps: PaymentsDeps): Promise<CollectRun> {
  const now = deps.clock.now().toString();
  const out: CollectRun = { charged: 0, failed: 0, asked: 0, told: 0, cancelled: 0 };
  const orgs = await withoutTenant(deps.db, (tx) => orgsWithOpenAmounts(tx, now, LOOKS_AT));
  await eachOrg(deps.log, "payments.collect", orgs, async (orgId) => {
    const open = await asSystem(deps.db, orgId, (tx) => outlook(deps, tx, orgId, LOOKS_AT));
    await oneByOne(
      open.filter((a) => a.cancelled || stepNow(deps, a) !== null),
      async (a) => {
        for (const what of await collectOne(deps, orgId, a)) out[what]++;
      },
      (a, err) => {
        out.failed++;
        deps.log.error({ orgId, scheduleId: a.id, err }, "payments.collect.error");
      },
    );
  });
  if (Object.values(out).some((n) => n > 0)) deps.log.info(out, "payments.collect.done");
  return out;
}

async function collectOne(
  deps: PaymentsDeps,
  orgId: string,
  { id, bookingId }: Pick<Outlook, "id" | "bookingId">,
): Promise<Array<keyof CollectRun>> {
  const run: TxRunner = (fn) => asSystem(deps.db, orgId, fn);
  const look = () => run(async (tx) => (await outlook(deps, tx, orgId, { id }))[0]);
  // the stay may have moved since the plan was written: what counts is what is owed today
  await run((tx) => followPayments(deps, tx, orgId, bookingId));
  let now = await look();
  if (!now) return ["cancelled"];
  const done: Array<keyof CollectRun> = [];
  if (stepNow(deps, now) === "charge") {
    const r = await chargeKeptCard(deps, orgId, id, run);
    if (r.state === "paid") return ["charged"];
    // no answer: the sweep finds out, and until it has nobody is asked for this money
    if (r.state !== "declined") return [];
    done.push("failed");
    now = (await look())!;
  }
  const step = stepNow(deps, now);
  if (step === "ask" && (await askForPayment(deps, orgId, id, run, letterFor(now))) === "asked")
    done.push("asked");
  if (step === "tell" && (await tellOfCharge(deps, orgId, id, run))) done.push("told");
  return done;
}
