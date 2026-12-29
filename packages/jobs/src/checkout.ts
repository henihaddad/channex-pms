import {
  bookingReference,
  directBookingRevision,
  Id,
  letterheadParams,
  LocalDate,
  NEVER_WENT,
  NOBODY_KNOWS,
  openDirect,
  wishLines,
  withoutEnding,
  amountText,
  type PaymentIntent,
  type PaymentProvider,
  type Quote,
  type StayTerms,
} from "@pms/core";
import {
  asSystem,
  DrizzleBillingRepository,
  DrizzleDepositRepository,
  DrizzleGuestRepository,
  DrizzleLetterheadRepository,
  DrizzleMessagingRepository,
  DrizzlePaymentScheduleRepository,
  DrizzleTermsRepository,
  lockPlaces,
  rawRows,
  sql,
  withoutTenant,
  type HoldRow,
  type PaymentAttempt,
  type Tx,
} from "@pms/db";
import { planAccess } from "./access.js";
import { askFor, attemptsOf, cameIn, goOn, notPaid, type NotPaid } from "./attempts.js";
import { freeForGuest, recomputeAvailability } from "./availability.js";
import {
  applyDirectRevision,
  applyDiscount,
  audit,
  cancellationPolicy,
  EngineError,
  lastNight,
  priceHold,
  repoFor,
  type EngineDeps,
} from "./booking-engine.js";
import { followPayments, writeCharges } from "./booking-money.js";
import type { TxRunner } from "./channels.js";
import { eachOrg, oneByOne } from "./each-org.js";
import {
  confirmationMail,
  countAsAsked,
  guestPageLink,
  sendQuietly,
  type GuestMail,
} from "./guest-mail.js";
import {
  backKey,
  endOf,
  mayStep,
  sendBack,
  tooLateToRepeat,
  watchMoneyBack,
  type SeeTo,
  type SentBack,
  type StuckEnd,
} from "./money-back.js";

/**
 * The end of a checkout on the host's own site (spec 10 §10.4): the room is kept, the guest pays,
 * and what was a hold becomes a booking. The guest may be gone by then: whoever paid gets the
 * booking all the same (never silently lose one), and money that comes when the room has gone to
 * somebody else goes back by itself.
 */

/** So long the room is kept for a guest who is about to pay, also when their time runs out. */
const PAYING_MINUTES = 10;
/** And so long from the start of a payment nobody has heard the end of: with their bank, or lost. */
const UNHEARD_MINUTES = 40;
/** Whoever took longer than the room was kept goes on without searching again, if nobody came. */
const LATE_MINUTES = 60;

const later = (iso: string, minutes: number): string =>
  new Date(Date.parse(iso) + minutes * 60_000).toISOString();

const gone = (): EngineError =>
  new EngineError("hold_gone", "Your hold has expired; please search again");
const paidBack = (): EngineError =>
  new EngineError("paid_back", "The room has gone; your payment is on its way back");

/** Whether this booking asks the guest to leave a card for what comes later (PAY-8). */
export const keepsCard = (payments: PaymentProvider, quote: Quote): boolean =>
  payments.keepsCards === true && payments.keepCard !== undefined && quote.keepCard;

// ---- the room ------------------------------------------------------------------------------------------

/**
 * Keep the room for a guest until then, also when their time ran out and nobody else came. False
 * when somebody did: nobody is charged for a room that is gone.
 */
async function keepRoom(
  deps: EngineDeps,
  tx: Tx,
  orgId: string,
  hold: HoldRow,
  until: string,
): Promise<boolean> {
  const repo = repoFor(deps, tx, orgId);
  const nowIso = deps.clock.now().toString();
  if (hold.state === "held" && hold.expiresAt > nowIso) {
    if (hold.expiresAt < until) await repo.updateHold(hold.id, { expiresAt: until });
    return true;
  }
  // its time is over, so it no longer counts: is the room still nobody's? Asked as in `createHold`,
  // one guest after the other; how late strangers may book is not this guest's question
  await lockPlaces(tx, [hold.propertyId]);
  const nowMs = Date.parse(nowIso);
  const { propertyId, roomTypeId, arrivalDate: from } = hold;
  const to = lastNight(hold.departureDate);
  const nights = await freeForGuest(
    tx,
    orgId,
    { propertyId, roomTypeId, from, to, nowMs },
    new Set(),
  );
  if (nights.length === 0 || nights.some((n) => openDirect(n) < hold.rooms)) return false;
  await repo.updateHold(hold.id, { state: "held", expiresAt: until });
  await recomputeAvailability(tx, orgId, roomTypeId, from, to, nowMs, "direct_hold");
  return true;
}

// ---- confirm (BE-6, BE-7, BE-8) ----------------------------------------------------------------------

type Confirmed = Extract<ConfirmResult, { state: "confirmed" }>;

/** A checkout as it stands: what is kept, for whom, the last try to pay it and the booking it became. */
export async function checkoutOf(
  deps: Pick<EngineDeps, "crypto">,
  tx: Tx,
  orgId: string,
  holdId: string,
): Promise<{ hold: HoldRow; last: PaymentAttempt | null; booked: Confirmed | null } | null> {
  const hold = await repoFor(deps, tx, orgId).hold(holdId);
  if (!hold) return null;
  return {
    hold,
    last: await attemptsOf(tx, orgId).latest({ holdId }),
    booked: hold.bookingId ? await already(tx, hold.bookingId) : null,
  };
}

export interface ConfirmInput {
  holdId: string;
  /**
   * From the processor's card field, never a PAN; none on a page of its own, or when the guest only
   * wants to know what became of the payment they started.
   */
  paymentMethodToken: string | null;
  /** They come back from the processor's page: what became of it, before anything new. */
  back?: boolean;
}

export type ConfirmResult =
  | { state: "confirmed"; bookingId: string; reference: string; portalToken: string | null }
  | (NotPaid & { holdId: string });

/**
 * The confirm button. The processor is never asked inside a transaction: the room is kept and the
 * try written down, the card is charged, then the booking is made. A try that is still open comes
 * first, so whoever presses twice, or comes back after a lost answer, pays once and gets one
 * booking (BE-6).
 */
export async function confirmBooking(
  deps: EngineDeps,
  orgId: string,
  input: ConfirmInput,
  run: TxRunner,
): Promise<ConfirmResult> {
  const { payments } = deps;
  const hosted = payments.checkout === "redirect";
  const token = input.paymentMethodToken ?? "";
  /** They only want to know what became of the payment they began. */
  const asks = hosted ? input.back === true : token === "";
  const found = await run((tx) => checkoutOf(deps, tx, orgId, input.holdId));
  if (!found) throw gone();
  const { hold, last, booked } = found;
  if (booked) return booked;
  if (last?.state === "returning" || last?.state === "returned") throw paidBack();
  const { dueNowMinor } = hold.quote;
  const wasLeft = last?.state === "left" && asks;
  if (last && (last.state === "open" || wasLeft)) {
    const wish = { finish: asks, amountMinor: dueNowMinor };
    const r = await goOn(deps, orgId, last, wish, run);
    // a page from before their room was given back, and not paid on: it holds nobody up
    const unpaid = wasLeft && r !== null && r !== "gone" && !cameIn(r);
    if (r !== "gone" && !unpaid) return settleCheckout(deps, orgId, last, r, run);
  }
  const { guest } = hold;
  if (!guest) throw new EngineError("guest_required", "Guest details are missing");
  const keep = keepsCard(payments, hold.quote);
  if (dueNowMinor === 0 && !keep) {
    const made = await run(async (tx) => {
      const mine = await takeHold(deps, tx, orgId, hold.id);
      return "state" in mine
        ? { result: mine, mail: null }
        : makeBooking(deps, tx, orgId, mine.hold, null);
    });
    return announce(deps, orgId, made, run);
  }
  // a page that waited for an answer, and the answer has come in the meantime
  if (asks && last?.state === "failed")
    return { state: "declined", holdId: hold.id, reason: last.failure ?? "" };
  if (asks && !hosted) throw new EngineError("payment_required", "A payment method is required");

  const begun = await run(async (tx) => {
    const mine = await takeHold(deps, tx, orgId, hold.id);
    if ("state" in mine) return mine;
    return attemptsOf(tx, orgId).begin({
      holdId: hold.id,
      bookingId: null,
      amountMinor: dueNowMinor,
      currency: hold.quote.currency,
      provider: payments.kind,
      source: "guest",
      keepCard: keep,
      createdBy: null,
      createdAt: deps.clock.now().toString(),
    });
  });
  if (begun.state === "confirmed" || begun.state === "waiting") return begun;
  const keepFor = { name: `${guest.name} ${guest.surname}`.trim(), email: guest.email };
  const intent = await askFor(deps, begun, (once) =>
    dueNowMinor === 0
      ? payments.keepCard!({ ...once, paymentMethodToken: token, keepFor })
      : payments.createIntent({
          amountMinor: dueNowMinor,
          currency: hold.quote.currency,
          paymentMethodToken: token,
          capture: "automatic",
          // a hosted checkout (Whop) brings the guest back to this one, which confirms again
          ...(hosted
            ? {
                returnUrl: `${withoutEnding(deps.appUrl ?? "", "/")}/book/${hold.propertyId}/checkout/${hold.id}?paid=1`,
              }
            : {}),
          description: `Stay ${hold.arrivalDate} → ${hold.departureDate}`,
          ...once,
          ...(keep ? { keepFor } : {}),
        }),
  );
  return settleCheckout(deps, orgId, begun, intent, run);
}

async function already(tx: Tx, bookingId: string): Promise<Confirmed> {
  const [r] = await rawRows<{ code: string | null }>(
    tx,
    sql`select ota_reservation_code as code from booking where id = ${bookingId}`,
  );
  const reference = r?.code ?? bookingReference(bookingId);
  return { state: "confirmed", bookingId, reference, portalToken: null };
}

/**
 * The checkout, held until the transaction ends, and its room kept a little longer. A second click
 * waits here, and then finds the booking made or the payment begun.
 */
async function takeHold(
  deps: EngineDeps,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<{ hold: HoldRow } | Confirmed | { state: "waiting"; holdId: string }> {
  const nowIso = deps.clock.now().toString();
  const hold = await repoFor(deps, tx, orgId).hold(id, true);
  if (!hold) throw gone();
  if (hold.bookingId) return already(tx, hold.bookingId);
  if ((await attemptsOf(tx, orgId).latest({ holdId: id }))?.state === "open")
    return { state: "waiting", holdId: id };
  const late = later(hold.expiresAt, LATE_MINUTES) <= nowIso;
  if (late || !(await keepRoom(deps, tx, orgId, hold, later(nowIso, PAYING_MINUTES)))) throw gone();
  return { hold };
}

// ---- what became of a payment ------------------------------------------------------------------------

interface Made {
  result: ConfirmResult;
  mail: GuestMail | null;
}

/** The mail that says so comes after the booking: a mail server that is down undoes nothing. */
async function announce(
  deps: EngineDeps,
  orgId: string,
  { result, mail }: Made,
  run: TxRunner,
): Promise<ConfirmResult> {
  if (mail && (await sendQuietly(deps, mail)) && result.state === "confirmed")
    await run((tx) => countAsAsked(deps, tx, orgId, result.bookingId, mail));
  return result;
}

/**
 * Write down what became of a try at the checkout, exactly once however many ask for it: the guest
 * who comes back, the job that gives rooms back, the one that looks for answers. Null: no answer
 * yet.
 */
export async function settleCheckout(
  deps: EngineDeps,
  orgId: string,
  attempt: PaymentAttempt,
  intent: PaymentIntent | null,
  run: TxRunner,
): Promise<ConfirmResult> {
  const holdId = attempt.holdId!;
  let r: Made | { back: PaymentAttempt; result: Confirmed | null };
  try {
    r = await run((tx) => settle(deps, tx, orgId, holdId, attempt.id, intent));
  } catch (err) {
    if (err instanceof EngineError && err.code !== "booking_invalid") throw err;
    if (intent === null || !cameIn(intent)) throw err;
    // the money is taken: the room is kept, `payments.sweep` tries again, and this says so loudly
    deps.log.error(
      { orgId, holdId, payment: intent.intentId, err },
      "booking_engine.paid_hold_not_converted",
    );
    await run(async (tx) => {
      await attemptsOf(tx, orgId).update(attempt.id, { intentRef: intent.intentId });
      const hold = await repoFor(deps, tx, orgId).hold(holdId, true);
      const until = later(deps.clock.now().toString(), UNHEARD_MINUTES);
      if (hold && !hold.bookingId) await keepRoom(deps, tx, orgId, hold, until);
    });
    return { state: "waiting", holdId };
  }
  if ("mail" in r) return announce(deps, orgId, r, run);
  await sendMoneyBack(deps, orgId, r.back.id, run);
  if (r.result) return r.result;
  throw r.back.amountMinor > 0 ? paidBack() : gone();
}

async function settle(
  deps: EngineDeps,
  tx: Tx,
  orgId: string,
  holdId: string,
  attemptId: string,
  intent: PaymentIntent | null,
): Promise<Made | { back: PaymentAttempt; result: Confirmed | null }> {
  const repo = repoFor(deps, tx, orgId);
  const attempts = attemptsOf(tx, orgId);
  // the checkout first, then the try: in this order everywhere
  const hold = await repo.hold(holdId, true);
  const a = await attempts.get(attemptId, true);
  if (!hold || !a) throw gone();
  if (a.state === "paid" && a.bookingId)
    return { result: await already(tx, a.bookingId), mail: null };
  if (a.state === "returning" || a.state === "returned") throw paidBack();
  const nowIso = deps.clock.now().toString();
  if (intent === null || !cameIn(intent)) {
    if (a.state === "failed" || a.state === "dropped")
      return { result: { state: "declined", holdId, reason: a.failure ?? "" }, mail: null };
    const answer: NotPaid =
      intent === null ? { state: "waiting" } : await notPaid(deps, tx, orgId, a, intent);
    // one they left for another says nothing about how long the room is needed
    if (hold.state === "held" && a.state === "open") {
      const soon = later(nowIso, PAYING_MINUTES);
      const unheard = later(a.createdAt, UNHEARD_MINUTES);
      // while nobody knows the room is really kept; after a refusal for as long as another card takes
      if (answer.state !== "declined" && hold.expiresAt < unheard)
        await repo.updateHold(holdId, { expiresAt: unheard });
      if (answer.state === "declined" && hold.expiresAt > soon)
        await repo.updateHold(holdId, { expiresAt: soon });
    }
    return { result: { ...answer, holdId }, mail: null };
  }
  if (!hold.bookingId && (await keepRoom(deps, tx, orgId, hold, later(nowIso, PAYING_MINUTES))))
    return makeBooking(deps, tx, orgId, hold, { attempt: a, intent });
  // the room has gone to somebody else, or this checkout is booked with another payment
  return {
    back: await noUseForIt(deps, tx, orgId, hold, a, intent),
    result: hold.bookingId ? await already(tx, hold.bookingId) : null,
  };
}

/** The booking, on the one booking path (spec 08 §8.11), in the room that was kept for its guest. */
async function makeBooking(
  deps: EngineDeps,
  tx: Tx,
  orgId: string,
  hold: HoldRow,
  paid: { attempt: PaymentAttempt; intent: PaymentIntent } | null,
): Promise<Made> {
  const repo = repoFor(deps, tx, orgId);
  const nowIso = deps.clock.now().toString();
  const guest = hold.guest!;
  // a checkout begun before its terms were kept: they are worked out once more
  const now = hold.terms
    ? null
    : await priceHold(deps, tx, orgId, {
        propertyId: hold.propertyId,
        roomTypeId: hold.roomTypeId,
        ratePlanId: hold.ratePlanId,
        arrivalDate: hold.arrivalDate,
        departureDate: hold.departureDate,
        adults: hold.adults,
        children: hold.children,
        childAges: hold.childAges,
        pets: hold.pets,
        extras: hold.extras,
        promoCode: hold.promoCode,
        locale: hold.locale,
      }).catch((e: unknown) => {
        if (e instanceof EngineError) return null;
        throw e;
      });
  // BE-1: the price shown is the price charged. The quote on the hold is what the guest saw,
  // and the terms it was worked out from are what the booking is made on.
  const quote = hold.quote;
  const terms: StayTerms = hold.terms ?? {
    pets: 0,
    fees: [],
    waived: [],
    extras: now?.terms.extras ?? [],
    taxes: now?.terms.taxes ?? (await repo.settings(hold.propertyId)).taxes,
    discount: quote.discount,
    rules: now?.terms.rules ?? [],
    cancellation: await cancellationPolicy(tx, hold.propertyId),
    askGuest: true,
  };
  const nightly = quote.nightly ?? nightlyFrom(hold);
  const discounted = applyDiscount(nightly, quote.discountMinor);
  const wishes = wishLines(guest.requests);
  const rev = directBookingRevision(
    {
      bookingId: Id.next(),
      propertyId: hold.propertyId,
      roomTypeId: hold.roomTypeId,
      ratePlanId: hold.ratePlanId,
      arrivalDate: hold.arrivalDate,
      departureDate: hold.departureDate,
      currency: quote.currency,
      occupancy: {
        adults: hold.adults,
        children: hold.children,
        infants: 0,
        ...(hold.childAges.length ? { ages: hold.childAges } : {}),
      },
      customer: {
        name: guest.name,
        surname: guest.surname,
        email: guest.email,
        ...(guest.phone ? { phone: guest.phone } : {}),
        language: guest.language,
      },
      ...(wishes.length > 0 ? { told: { wishes } } : {}),
      source: "direct",
      nowIso,
    },
    {
      ok: true,
      reasons: [],
      totalMinor: Object.values(discounted).reduce((a, b) => a + b, 0),
      nightly: discounted,
    },
  );
  if (!rev.ok) throw new EngineError("booking_invalid", rev.error.message);
  const bookingId = await applyDirectRevision(deps, tx, orgId, rev.value, "direct_booking", {
    holdId: hold.id,
  });
  if (hold.consentMarketing)
    await new DrizzleGuestRepository(tx, orgId, deps.crypto).wantsNews(bookingId, nowIso);
  if (quote.promoCode) await repo.usePromo(quote.promoCode);

  // folio: fees, extras and taxes as lines of their own, the payment as captured (spec 10 §10.5),
  // then what the rules still expect after today's payment (§10.4b)
  await new DrizzleTermsRepository(tx, orgId).save(bookingId, terms);
  await writeCharges(tx, orgId, bookingId);
  if (paid) {
    const { attempt, intent } = paid;
    let paymentId: string | null = null;
    if (attempt.amountMinor > 0) {
      const billing = new DrizzleBillingRepository(tx, orgId);
      paymentId = await billing.addPayment(await billing.ensureFolio(bookingId), {
        method: "card",
        amountMinor: attempt.amountMinor,
        state: "captured",
        providerRef: intent.intentId,
      });
    }
    await attemptsOf(tx, orgId).update(attempt.id, {
      state: "paid",
      intentRef: intent.intentId,
      bookingId,
      paymentId,
      settledAt: nowIso,
    });
    if (intent.savedCard)
      await new DrizzlePaymentScheduleRepository(tx, orgId).keepCard(
        bookingId,
        await deps.crypto.seal(intent.savedCard),
        intent.card,
      );
  }
  await followPayments(deps, tx, orgId, bookingId);
  if (quote.deposit)
    await new DrizzleDepositRepository(tx, orgId).ask({
      ...quote.deposit,
      bookingId,
      currency: quote.currency,
      createdBy: null,
      createdAt: nowIso,
    });

  // the direct thread (spec 10 §10.6), the door code (spec 15 M7 exit), the portal link, the mail (BE-7)
  await new DrizzleMessagingRepository(tx, orgId, deps.crypto).ensureThreadForBooking(bookingId);
  await planAccess(deps, tx, orgId, { propertyId: hold.propertyId, bookingIds: [bookingId] });
  const page = await guestPageLink(deps, tx, orgId, bookingId, hold.departureDate);
  await audit(
    deps,
    tx,
    orgId,
    hold.id,
    "booking:create",
    { kind: "booking", id: bookingId },
    {
      holdId: hold.id,
      totalMinor: quote.totalMinor,
      paid: paid?.attempt.amountMinor ?? 0,
    },
  );
  return {
    result: { ...(await already(tx, bookingId)), portalToken: page.token },
    mail: await confirmationMail(deps, tx, orgId, bookingId, page.url),
  };
}

function nightlyFrom(hold: HoldRow): Record<string, number> {
  // a quote stored without its nights: even split, remainder on the last night
  const out: Record<string, number> = {};
  const nights = hold.quote.nights;
  const each = Math.floor(hold.quote.roomMinor / nights);
  let d = LocalDate.parse(hold.arrivalDate);
  for (let i = 0; i < nights; i++, d = d.plusDays(1))
    out[d.toString()] = i === nights - 1 ? hold.quote.roomMinor - each * (nights - 1) : each;
  return out;
}

// ---- money nobody has a use for any more -------------------------------------------------------------

/** Its room has gone, or its checkout is booked with another payment: it is to go back. */
async function noUseForIt(
  deps: EngineDeps,
  tx: Tx,
  orgId: string,
  hold: HoldRow,
  a: PaymentAttempt,
  intent: PaymentIntent,
): Promise<PaymentAttempt> {
  const attempts = attemptsOf(tx, orgId);
  // a card that was only kept has cost nobody anything
  const took = a.amountMinor > 0;
  await attempts.update(a.id, {
    state: took ? "returning" : "dropped",
    intentRef: intent.intentId,
    settledAt: deps.clock.now().toString(),
  });
  if (took)
    await audit(
      deps,
      tx,
      orgId,
      hold.id,
      "payment:refund",
      { kind: "hold", id: hold.id },
      {
        amountMinor: a.amountMinor,
        currency: a.currency,
        why: hold.bookingId ? "paid_twice" : "room_gone",
      },
    );
  return (await attempts.get(a.id))!;
}

/** Paid, and no booking could be made of it however often it was tried: the money goes back. */
export async function neverBooked(
  deps: EngineDeps,
  orgId: string,
  { id, holdId }: PaymentAttempt,
  intent: PaymentIntent,
  run: TxRunner,
): Promise<void> {
  await run(async (tx) => {
    const hold = await repoFor(deps, tx, orgId).hold(holdId!, true);
    const a = await attemptsOf(tx, orgId).get(id, true);
    if (hold && a && !a.bookingId) await noUseForIt(deps, tx, orgId, hold, a, intent);
  });
  await sendMoneyBack(deps, orgId, id, run);
}

/**
 * Send a payment back that came when there was no use for it any more, and tell its guest. As long
 * as nobody knows whether it went, `payments.sweep` asks again with the same key; where the
 * processor refuses, or cannot be reached for most of a day, somebody has to see to it. `told`: its
 * guest has read already that it has yet to be sent.
 */
export async function sendMoneyBack(
  deps: EngineDeps,
  orgId: string,
  attemptId: string,
  run: TxRunner,
  told = false,
): Promise<SentBack> {
  const a = await run((tx) => attemptsOf(tx, orgId).get(attemptId));
  if (a?.state !== "returning" || a.failure !== null || !a.intentRef || !a.settledAt) return null;
  const { payments, clock, log } = deps;
  const end =
    a.provider !== payments.kind || tooLateToRepeat(a.settledAt, clock)
      ? { done: false as const, why: NOBODY_KNOWS }
      : await sendBack(deps, {
          intentRef: a.intentRef,
          amountMinor: a.amountMinor,
          key: backKey("attempt", a.id, a.settledAt),
        });
  if (end === null) return null;
  const letter = await run(async (tx) => {
    const attempts = attemptsOf(tx, orgId);
    const now = await attempts.get(attemptId, true);
    if (now?.state !== "returning" || now.failure !== null) return null;
    await attempts.update(attemptId, {
      ...(end.done ? { state: "returned", refundRef: end.ref || null } : { failure: end.why }),
      settledAt: clock.now().toString(),
    });
    await watchMoneyBack(tx, orgId, clock.now().epochMilliseconds);
    return end.done || !told ? returnedMail(deps, tx, orgId, now, end.done) : null;
  });
  if (!end.done) log.error({ orgId, attemptId, why: end.why }, "payment.not_sent_back");
  await sendQuietly(deps, letter);
  return end;
}

/** Somebody sees to a payment that would not go back; the job does it as well, once a day. */
export async function seeToPayment(
  deps: EngineDeps,
  orgId: string,
  { id, step }: SeeTo,
  run: TxRunner,
): Promise<StuckEnd> {
  const settledAt = deps.clock.now().toString();
  const gone = { state: "returned", failure: null, refundRef: null, settledAt } as const;
  const to = {
    // a processor remembers its refusals: another moment makes it another request
    again: { failure: null, settledAt },
    byHand: gone,
    gone,
    notGone: { failure: NEVER_WENT },
  };
  const mine = await run(async (tx) => {
    const attempts = attemptsOf(tx, orgId);
    const a = await attempts.get(id, true);
    if (a?.state !== "returning" || !mayStep(step, a.failure)) return false;
    await attempts.update(id, to[step]);
    if (step !== "again") await watchMoneyBack(tx, orgId, deps.clock.now().epochMilliseconds);
    return true;
  });
  if (!mine) return { state: "closed" };
  if (step === "again") return endOf(await sendMoneyBack(deps, orgId, id, run, true));
  return { state: step === "notGone" ? "open" : "done" };
}

/** Tells a guest that the room had gone when their payment came, or that they paid twice. */
async function returnedMail(
  deps: EngineDeps,
  tx: Tx,
  orgId: string,
  a: PaymentAttempt,
  sent: boolean,
): Promise<GuestMail | null> {
  const hold = a.holdId ? await repoFor(deps, tx, orgId).hold(a.holdId) : null;
  const head =
    hold && (await new DrizzleLetterheadRepository(tx, orgId).forProperty(hold.propertyId));
  if (!hold?.guest || !head) return null;
  const { arrivalDate: arrival, departureDate: departure } = hold;
  const site = `${withoutEnding(deps.appUrl ?? "", "/")}/book/${hold.propertyId}`;
  return {
    to: hold.guest.email,
    template: "payment_returned",
    locale: hold.guest.language || hold.locale,
    params: {
      ...letterheadParams(head),
      name: hold.guest.name,
      amount: amountText(a.amountMinor, a.currency, hold.guest.language || hold.locale),
      arrival,
      departure,
      ...(hold.bookingId
        ? { twice: "1" }
        : { url: `${site}?arrival=${arrival}&departure=${departure}` }),
      ...(sent ? { sent: "1" } : {}),
    },
  };
}

// ---- the jobs ----------------------------------------------------------------------------------------

/** Rooms of guests whose time is over are given back; scheduled every minute (BE-5). */
export async function expireHolds(deps: EngineDeps, orgId?: string): Promise<number> {
  const nowIso = deps.clock.now().toString();
  const orgs = orgId
    ? [orgId]
    : (
        await withoutTenant(deps.db, (tx) =>
          rawRows<{ org_id: string }>(
            tx,
            sql`select distinct org_id from booking_hold where state = 'held' and expires_at <= ${nowIso}`,
          ),
        )
      ).map((r) => r.org_id);
  let released = 0;
  await eachOrg(deps.log, "holds.expire", orgs, async (org) => {
    const expired = await asSystem(deps.db, org, (tx) =>
      repoFor(deps, tx, org).expiredHolds(nowIso),
    );
    // each by itself: one that cannot be settled keeps no other guest from a room or a booking
    const given = await oneByOne(
      expired,
      (h) => endHold(deps, org, h, nowIso),
      (h, err) => {
        deps.log.error({ orgId: org, holdId: h.id, err }, "booking_engine.hold_not_settled");
      },
    );
    released += given.filter(Boolean).length;
  });
  return released;
}

type ExpiredHold = Awaited<ReturnType<ReturnType<typeof repoFor>["expiredHolds"]>>[number];

/**
 * A checkout whose time is over. Whoever paid and never came back still gets the booking; a payment
 * nobody finished is let go of, so that it cannot be paid for a room that is given back. True when
 * the room is free again.
 */
async function endHold(
  deps: EngineDeps,
  orgId: string,
  h: ExpiredHold,
  nowIso: string,
): Promise<boolean> {
  const run: TxRunner = (fn) => asSystem(deps.db, orgId, fn);
  const last = await run((tx) => attemptsOf(tx, orgId).latest({ holdId: h.id }));
  if (last?.state === "open") {
    const r = await goOn(deps, orgId, last, { finish: false, amountMinor: null }, run);
    if (r !== null && r !== "gone")
      try {
        await settleCheckout(deps, orgId, last, r, run);
        return false;
      } catch (err) {
        // the room had gone a moment ago, and the money is on its way back
        if (!(err instanceof EngineError)) throw err;
      }
  }
  return run(async (tx) => {
    if (!(await repoFor(deps, tx, orgId).expireHold(h.id, nowIso))) return false;
    await recomputeAvailability(
      tx,
      orgId,
      h.roomTypeId,
      h.arrivalDate,
      lastNight(h.departureDate),
      Date.parse(nowIso),
      "direct_hold_expired",
    );
    return true;
  });
}
