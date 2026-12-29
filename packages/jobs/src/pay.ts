import {
  withoutEnding,
  type Clock,
  type Crypto,
  type Mailer,
  type PaymentIntent,
  type PaymentProvider,
} from "@pms/core";
import {
  DrizzlePaymentPlanRepository,
  DrizzlePaymentScheduleRepository,
  DrizzleTermsRepository,
  type Db,
  type PaidFor,
  type PaymentAttempt,
  type StayMoney,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import {
  askFor,
  attemptsOf,
  cameIn,
  goOn,
  minutesSince,
  notPaid,
  type NotPaid,
} from "./attempts.js";
import type { TxRunner } from "./channels.js";
import { guestContact } from "./guest-contact.js";
import { sendQuietly, type MoneyLetter } from "./guest-mail.js";

/**
 * What a booking is asked for after it was made, paid by its guest on a page of their own or taken
 * from the card they left (spec 10 §10.4b, §10.4d): an amount of the stay (`payments.ts`) or the
 * damage deposit (`deposits.ts`). What it is and what becomes of it is theirs; that nobody pays it
 * twice, and that no answer gets lost, is the same for both and stands here.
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

/** Something to pay as it stands today: never what a browser says it is. */
export interface Payable {
  /** `closed`: nobody asks for it any more. */
  state: "open" | "paid" | "closed";
  bookingId: string;
  amountMinor: number;
  currency: string;
  /** `manual`: the amount is blocked on the card, and nothing is taken. */
  capture: "automatic" | "manual";
  /** What it is, for the list of the card processor. */
  name: string;
}

export interface ToPay {
  /** What its tries are written down for. */
  paidFor: PaidFor;
  /** `lock` holds it until the transaction ends, so that two tabs pay it once. */
  read(tx: Tx, how: { lock?: boolean; keptCard?: boolean }): Promise<Payable | null>;
  /** The money is there, or blocked: write it down, once. */
  paid(
    tx: Tx,
    a: PaymentAttempt,
    intent: PaymentIntent,
  ): Promise<{ paymentId: string | null; letter: MoneyLetter | null }>;
  /** The card they left was refused. */
  refused(tx: Tx, why: string): Promise<void>;
}

// ---- the page it is paid on ---------------------------------------------------------------------------------

/** Which stay a page is about, and how else to pay: the same on every page something is paid on. */
export interface PayPlace {
  bookingId: string;
  reference: string;
  property: { id: string; title: string; photoUrl: string | null; timezone: string };
  arrivalDate: string;
  departureDate: string;
  guestName: string | null;
  /** Other ways to pay, in the host's own words. */
  howToPay: string | null;
  /** They began to pay it, and nobody has heard the end of it. */
  underWay: boolean;
}

export async function payPlace(
  deps: Pick<PaymentsDeps, "crypto">,
  tx: Tx,
  orgId: string,
  bookingId: string,
  paidFor: PaidFor,
): Promise<{ place: PayPlace; stay: StayMoney } | null> {
  const stay = await new DrizzleTermsRepository(tx, orgId).stay(bookingId);
  const who = await guestContact(deps, tx, orgId, bookingId);
  if (!stay || !who) return null;
  return {
    stay,
    place: {
      bookingId,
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
      howToPay: await new DrizzlePaymentPlanRepository(tx, orgId).howToPay(),
      underWay: (await attemptsOf(tx, orgId).latest(paidFor))?.state === "open",
    },
  };
}

/** The address of the page something is paid on: the same one each time it is asked for. */
export async function payPageLink(
  deps: Pick<PaymentsDeps, "crypto" | "appUrl">,
  links: {
    linkToken(id: string): Promise<string | null>;
    setLink(id: string, token: { hash: string; sealed: string }): Promise<void>;
  },
  id: string,
): Promise<string> {
  const sealed = await links.linkToken(id);
  const token = sealed ? await deps.crypto.open(sealed) : deps.crypto.randomToken(24);
  if (!sealed)
    await links.setLink(id, {
      hash: deps.crypto.sha256Hex(token),
      sealed: await deps.crypto.seal(token),
    });
  return `${withoutEnding(deps.appUrl ?? "", "/")}/pay/${token}`;
}

// ---- the guest pays on the page (PAY-7) ---------------------------------------------------------------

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
 * A try that is still open comes first, so whoever presses twice, in two tabs or after a lost
 * answer, pays once.
 */
export async function payOnPage(
  deps: PaymentsDeps,
  orgId: string,
  w: ToPay,
  input: PayInput,
  run: TxRunner,
): Promise<PayResult> {
  const redirect = deps.payments.checkout === "redirect";
  const token = input.paymentMethodToken ?? "";
  const found = await run(async (tx) => {
    const p = await w.read(tx, {});
    return p && { p, last: await attemptsOf(tx, orgId).latest(w.paidFor) };
  });
  if (!found) return { state: "closed" };
  const { p, last } = found;
  if (p.state === "paid") return { state: "paid" };
  /** They only want to know what became of the payment they began. */
  const asks = redirect ? input.back === true : token === "";
  if (last?.state === "open") {
    const wish = { finish: asks && p.state === "open", amountMinor: p.amountMinor };
    const r = await goOn(deps, orgId, last, wish, run);
    if (r !== "gone") return settleTry(deps, orgId, w, last.id, r, run);
  }
  if (p.state === "closed") return { state: "closed" };
  // a page that waited for an answer, and the answer has come in the meantime
  if (asks && last?.state === "failed") return { state: "declined", reason: last.failure ?? "" };
  if (asks && !redirect) return { state: "card_needed" };

  const begun = await begin(deps, orgId, w, run, {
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
      capture: begun.capture,
      ...(redirect ? { returnUrl: input.returnUrl } : {}),
      description: begun.what,
      ...once,
      ...(attempt.keepCard && who?.email
        ? { keepFor: { name: who.fullName, email: who.email } }
        : {}),
    }),
  );
  return settleTry(deps, orgId, w, attempt.id, intent, run);
}

interface Begun extends Pick<Payable, "capture"> {
  attempt: PaymentAttempt;
  who: Awaited<ReturnType<typeof guestContact>>;
  what: string;
}

/**
 * Write down that something is about to be paid. It is locked and read once more: a second tab
 * that pressed the button in the same moment waits for the first.
 */
async function begin(
  deps: PaymentsDeps,
  orgId: string,
  w: ToPay,
  run: TxRunner,
  by: Pick<PaymentAttempt, "source" | "createdBy" | "keepCard">,
): Promise<Begun | { state: "paid" | "closed" | "waiting" }> {
  return run(async (tx) => {
    const p = await w.read(tx, { lock: true, keptCard: by.source !== "guest" });
    if (p?.state !== "open") return { state: p?.state ?? "closed" };
    const attempts = attemptsOf(tx, orgId);
    if ((await attempts.latest(w.paidFor))?.state === "open") return { state: "waiting" };
    const who = await guestContact(deps, tx, orgId, p.bookingId);
    const attempt = await attempts.begin({
      ...w.paidFor,
      bookingId: p.bookingId,
      amountMinor: p.amountMinor,
      currency: p.currency,
      provider: deps.payments.kind,
      createdAt: deps.clock.now().toString(),
      ...by,
      // nobody can be charged later without an address to write to when the bank refuses
      keepCard: by.keepCard && Boolean(who?.email),
    });
    return {
      attempt,
      who,
      capture: p.capture,
      what: `${p.name} · ${who?.reference ?? p.bookingId}`,
    };
  });
}

// ---- what became of it -----------------------------------------------------------------------------------

type Settled = Exclude<PayResult, { state: "card_needed" }>;

/** Write down what became of a try, and send the letter that says so. Null: no answer yet. */
export async function settleTry(
  deps: PaymentsDeps,
  orgId: string,
  w: ToPay,
  attemptId: string,
  intent: PaymentIntent | null,
  run: TxRunner,
): Promise<Settled> {
  if (intent === null) return { state: "waiting" };
  const { letter, ...result } = await run((tx) => settle(deps, tx, orgId, w, attemptId, intent));
  await sendQuietly(deps, letter);
  return result;
}

/**
 * The answer to a try, written down exactly once however many ask for it: the guest who comes back,
 * the sweep, a second tab.
 */
async function settle(
  deps: PaymentsDeps,
  tx: Tx,
  orgId: string,
  w: ToPay,
  attemptId: string,
  intent: PaymentIntent,
): Promise<(NotPaid | { state: "paid" } | { state: "closed" }) & { letter: MoneyLetter | null }> {
  const attempts = attemptsOf(tx, orgId);
  // what is paid first, then the try: in this order everywhere
  const p = await w.read(tx, { lock: true });
  const a = await attempts.get(attemptId, true);
  if (!p || !a) return { state: "closed", letter: null };
  if (a.state === "paid") return { state: "paid", letter: null };
  if (!cameIn(intent)) {
    if (a.state === "failed") return { state: "declined", reason: a.failure ?? "", letter: null };
    const r = await notPaid(deps, tx, orgId, a, intent);
    if (r.state === "declined" && a.source !== "guest") await w.refused(tx, r.reason);
    return { ...r, letter: null };
  }
  const { paymentId, letter } = await w.paid(tx, a, intent);
  await attempts.update(a.id, {
    state: "paid",
    intentRef: intent.intentId,
    paymentId,
    settledAt: deps.clock.now().toString(),
  });
  return { state: "paid", letter };
}

// ---- the card the guest left (PAY-8) -----------------------------------------------------------------------

/** A guest who began to pay this recently is still at it: their try is left alone. */
const STILL_AT_IT_MINUTES = 60;

export type ChargeResult =
  | Extract<PayResult, { state: "paid" | "closed" | "declined" | "waiting" }>
  /** The guest left no card, or this processor keeps none. */
  | { state: "no_card" };

/**
 * Take it from the card the guest left, by the job or by one of the team (`by`). Never while
 * another try is open: the guest may be paying it in this very moment, or the answer to an earlier
 * charge got lost, and then the card is not charged a second time.
 */
export async function takeFromCard(
  deps: PaymentsDeps,
  orgId: string,
  w: ToPay,
  run: TxRunner,
  by: string | null,
): Promise<ChargeResult> {
  const { payments } = deps;
  const found = await run(async (tx) => {
    const p = await w.read(tx, { keptCard: true });
    if (!p) return null;
    return {
      p,
      card: await new DrizzlePaymentScheduleRepository(tx, orgId).savedCard(p.bookingId),
      last: await attemptsOf(tx, orgId).latest(w.paidFor),
    };
  });
  if (!found) return { state: "closed" };
  const { p, card, last } = found;
  if (last?.state === "open") {
    const finish = minutesSince(last.createdAt, deps.clock) < STILL_AT_IT_MINUTES;
    const wish = { finish, amountMinor: p.amountMinor };
    const r = await goOn(deps, orgId, last, wish, run);
    if (r !== "gone") {
      const was = await settleTry(deps, orgId, w, last.id, r, run);
      if (was.state === "requires_action") return { state: "waiting" };
      if (was.state !== "declined") return was;
    }
  }
  if (!card || !payments.chargeSaved) return { state: "no_card" };
  const begun = await begin(deps, orgId, w, run, {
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
      capture: begun.capture,
      description: begun.what,
      ...once,
    }),
  );
  const r = await settleTry(deps, orgId, w, begun.attempt.id, intent, run);
  // nobody is there to answer a bank: the adapter has made a refusal of that already
  return r.state === "requires_action" ? { state: "waiting" } : r;
}

// ---- asking for it (PAY-7) -----------------------------------------------------------------------------------

/**
 * `no_way`: no card can be charged here, and the host has not written how else to pay them.
 * `airbnb`: its guests can't be asked for money at all.
 */
export type AskOutcome = "asked" | "no_email" | "airbnb" | "closed" | "not_sent" | "no_way";

/**
 * Write to a guest about something they are asked for: with the link to a page that takes a card, or
 * in the host's own words where none can be charged. A mail counts as asked once it is out, a message
 * in a conversation with the transaction it is written in; one that then fails there is looked for
 * (`undelivered`).
 */
export async function askGuest(
  deps: PaymentsDeps,
  run: TxRunner,
  letter: (tx: Tx) => Promise<MoneyLetter | Exclude<AskOutcome, "asked" | "not_sent">>,
  asked: (tx: Tx, at: string, messageId: string | null) => Promise<void>,
): Promise<AskOutcome> {
  const now = (): string => deps.clock.now().toString();
  const r = await run(async (tx) => {
    const l = await letter(tx);
    if (typeof l !== "string" && "messageId" in l) await asked(tx, now(), l.messageId);
    return l;
  });
  if (typeof r === "string") return r;
  if ("messageId" in r) return "asked";
  if (!(await sendQuietly(deps, r))) return "not_sent";
  await run((tx) => asked(tx, now(), null));
  return "asked";
}
